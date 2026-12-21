import { Router, Response } from "express";
import { z } from "zod";
import { supabaseAdmin } from "../../config/supabase";
import { AuthRequest, requirePermission } from "../../middleware/auth";
import { uuidParam } from "../../middleware/validate";
import { audit } from "../../services/audit";
import { can, Permission } from "../../services/permissions";
import { LOCALES } from "../../services/content.service";
import {
  SLUG_RE,
  filmCompleteness,
  uiCompleteness,
} from "../../services/film.service";

const router = Router();
router.param("id", uuidParam);
router.param("locale", (_req, res, next, value) =>
  (LOCALES as readonly string[]).includes(value)
    ? next()
    : res
        .status(400)
        .json({ message: `locale must be one of: ${LOCALES.join(", ")}` })
);

const uuid = z.string().uuid();
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((d) => !Number.isNaN(Date.parse(d)), "Not a real date");

const failDb = (res: Response, e: { code?: string; message: string }) =>
  e.code === "23505"
    ? res
        .status(409)
        .json({
          message: "That slug, number or featured film is already in use",
        })
    : res.status(400).json({ message: e.message });

/* ---------- film settings ---------- */

const meta = z
  .object({
    film_season_id: uuid.nullable(),
    season_order: z.number().int().min(0).max(1000).nullable(),
    featured: z.boolean(),
    listed: z.boolean(),
    release_status: z.enum(["in_the_making", "released"]),
    release_date: date.nullable(), // a CONFIRMED date only; leave empty until it is announced
    runtime_ms: z.number().int().min(1).max(86_400_000).nullable(),
  })
  .partial();

// everything the film editor needs in one call
router.get("/films/:id", async (req, res) => {
  const { data: film, error } = await supabaseAdmin
    .from("videos")
    .select("*")
    .eq("id", req.params.id)
    .maybeSingle();
  if (error) throw error;
  if (!film) return res.status(404).json({ message: "Film not found" });

  const [tr, cast, scenes, ui] = await Promise.all([
    supabaseAdmin
      .from("film_translations")
      .select("*")
      .eq("video_id", film.id)
      .order("locale"),
    supabaseAdmin
      .from("film_cast")
      .select("person_id,character_name,billing_order")
      .eq("video_id", film.id)
      .order("billing_order"),
    supabaseAdmin
      .from("scenes")
      .select("id", { count: "exact", head: true })
      .eq("video_id", film.id),
    uiCompleteness(),
  ]);
  res.json({
    film,
    translations: tr.data ?? [],
    cast: cast.data ?? [],
    scene_count: scenes.count ?? 0,
    languages: await filmCompleteness(film, ui),
  });
});

router.get("/films/:id/languages", async (req, res) => {
  const { data: film } = await supabaseAdmin
    .from("videos")
    .select("id,release_status")
    .eq("id", req.params.id)
    .maybeSingle();
  if (!film) return res.status(404).json({ message: "Film not found" });
  const ui = await uiCompleteness();
  res.json({
    film_id: film.id,
    release_status: film.release_status,
    ui,
    languages: await filmCompleteness(film, ui),
  });
});

router.patch(
  "/films/:id",
  requirePermission("film:write"),
  async (req: AuthRequest, res) => {
    const body = meta.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());

    const { data: film } = await supabaseAdmin
      .from("videos")
      .select("*")
      .eq("id", req.params.id)
      .maybeSingle();
    if (!film) return res.status(404).json({ message: "Film not found" });

    const next = { ...film, ...body.data };

    if (next.release_status === "released" && next.status !== "published")
      return res
        .status(400)
        .json({
          message:
            "A film can only be Released once its video is attached and the film is published",
        });

    if (next.listed) {
      const { data: en } = await supabaseAdmin
        .from("film_translations")
        .select("title,synopsis")
        .eq("video_id", film.id)
        .eq("locale", "en")
        .maybeSingle();
      if (!en?.title?.trim() || !en?.synopsis?.trim())
        return res
          .status(400)
          .json({
            message: "Add the English title and synopsis before listing a film",
          });
    }
    if (next.featured && !next.listed)
      return res
        .status(400)
        .json({ message: "Only a listed film can be featured" });

    if (body.data.film_season_id) {
      const { data: season } = await supabaseAdmin
        .from("film_seasons")
        .select("id")
        .eq("id", body.data.film_season_id)
        .maybeSingle();
      if (!season)
        return res.status(400).json({ message: "That season does not exist" });
    }

    if (body.data.featured === true)
      await supabaseAdmin
        .from("videos")
        .update({ featured: false })
        .eq("featured", true)
        .neq("id", film.id);

    const { data, error } = await supabaseAdmin
      .from("videos")
      .update(body.data)
      .eq("id", film.id)
      .select()
      .single();
    if (error) return failDb(res, error);

    const keys = Object.keys(body.data);
    await audit(req, {
      action: "film.settings.update",
      entityType: "film",
      entityId: film.id,
      filmId: film.id,
      summary: `Updated film settings: ${keys.join(", ")}`,
      before: Object.fromEntries(keys.map((k) => [k, film[k]])),
      after: body.data,
    });
    res.json(data);
  }
);

/* ---------- film info per language (published directly) ---------- */

const infoBody = z.object({
  title: z.string().trim().min(1).max(200),
  tagline: z.string().trim().max(300).nullable().optional(),
  synopsis: z.string().trim().max(5000).nullable().optional(),
  timeline_label: z.string().trim().max(120).nullable().optional(),
});

router.put("/films/:id/translations/:locale", async (req: AuthRequest, res) => {
  const allowed: Permission[] =
    req.params.locale === "en"
      ? ["film:write", "content:write"]
      : ["film:write", "content:translate"];
  if (!allowed.some((p) => can(req.user!.roles, p)))
    return res
      .status(403)
      .json({ message: `Requires one of: ${allowed.join(", ")}` });

  const body = infoBody.safeParse(req.body);
  if (!body.success) return res.status(400).json(body.error.flatten());

  const { data: film } = await supabaseAdmin
    .from("videos")
    .select("id")
    .eq("id", req.params.id)
    .maybeSingle();
  if (!film) return res.status(404).json({ message: "Film not found" });

  const { data, error } = await supabaseAdmin
    .from("film_translations")
    .upsert(
      { video_id: film.id, locale: req.params.locale, ...body.data },
      { onConflict: "video_id,locale" }
    )
    .select()
    .single();
  if (error) return res.status(400).json({ message: error.message });
  res.json(data);
});

router.delete(
  "/films/:id/translations/:locale",
  requirePermission("film:write"),
  async (req, res) => {
    const { error } = await supabaseAdmin
      .from("film_translations")
      .delete()
      .eq("video_id", req.params.id)
      .eq("locale", req.params.locale);
    if (error) return res.status(400).json({ message: error.message });
    res.status(204).send();
  }
);

/* ---------- cast: people are profile items ---------- */

router.put(
  "/films/:id/cast",
  requirePermission("film:write"),
  async (req, res) => {
    const body = z
      .object({
        cast: z
          .array(
            z.object({
              person_id: uuid,
              character_name: z.string().trim().max(200).nullable().optional(),
              billing_order: z.number().int().min(0).max(1000).optional(),
            })
          )
          .max(100),
      })
      .safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());

    const { data: film } = await supabaseAdmin
      .from("videos")
      .select("id")
      .eq("id", req.params.id)
      .maybeSingle();
    if (!film) return res.status(404).json({ message: "Film not found" });

    const ids = [...new Set(body.data.cast.map((c) => c.person_id))];
    if (ids.length !== body.data.cast.length)
      return res.status(400).json({ message: "A person is listed twice" });
    if (ids.length) {
      const { data: people } = await supabaseAdmin
        .from("content_items")
        .select("id,type")
        .in("id", ids);
      if (
        (people?.length ?? 0) !== ids.length ||
        people!.some((p: any) => p.type !== "profile")
      )
        return res
          .status(400)
          .json({ message: "Every cast member must be an existing profile" });
    }

    await supabaseAdmin.from("film_cast").delete().eq("video_id", film.id);
    if (ids.length) {
      const { error } = await supabaseAdmin.from("film_cast").insert(
        body.data.cast.map((c, i) => ({
          video_id: film.id,
          person_id: c.person_id,
          character_name: c.character_name ?? null,
          billing_order: c.billing_order ?? i,
        }))
      );
      if (error) return res.status(400).json({ message: error.message });
    }
    res.json({ cast: body.data.cast.length });
  }
);

/* ---------- seasons of films ---------- */

const seasonFields = z.object({
  slug: z.string().regex(SLUG_RE).max(80),
  number: z.number().int().min(1).max(999),
  title: z.string().trim().min(1).max(200),
  status: z.enum(["draft", "published"]),
  sort_order: z.number().int().min(0).max(1000),
});

router.get("/film-seasons", async (_req, res) => {
  const { data, error } = await supabaseAdmin
    .from("film_seasons")
    .select("*, films:videos(id)")
    .order("sort_order")
    .order("number");
  if (error) throw error;
  res.json(
    (data ?? []).map(({ films, ...s }: any) => ({
      ...s,
      film_count: films.length,
    }))
  );
});

router.get("/film-seasons/:id", async (req, res) => {
  const { data, error } = await supabaseAdmin
    .from("film_seasons")
    .select(
      "*, translations:film_season_translations(*), films:videos(id,slug,title,release_status,season_order,listed)"
    )
    .eq("id", req.params.id)
    .maybeSingle();
  if (error) throw error;
  if (!data) return res.status(404).json({ message: "Season not found" });
  res.json(data);
});

router.post(
  "/film-seasons",
  requirePermission("film:write"),
  async (req, res) => {
    const body = seasonFields
      .partial({ status: true, sort_order: true })
      .safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    const { data, error } = await supabaseAdmin
      .from("film_seasons")
      .insert(body.data)
      .select()
      .single();
    if (error) return failDb(res, error);
    res.status(201).json(data);
  }
);

router.patch(
  "/film-seasons/:id",
  requirePermission("film:write"),
  async (req, res) => {
    const body = seasonFields.partial().safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    if (!Object.keys(body.data).length)
      return res.status(400).json({ message: "Nothing to change" });
    const { data, error } = await supabaseAdmin
      .from("film_seasons")
      .update(body.data)
      .eq("id", req.params.id)
      .select()
      .maybeSingle();
    if (error) return failDb(res, error);
    if (!data) return res.status(404).json({ message: "Season not found" });
    res.json(data);
  }
);

// the films stay, they just leave the season
router.delete(
  "/film-seasons/:id",
  requirePermission("film:write"),
  async (req, res) => {
    const { error } = await supabaseAdmin
      .from("film_seasons")
      .delete()
      .eq("id", req.params.id);
    if (error) return res.status(400).json({ message: error.message });
    res.status(204).send();
  }
);

router.put(
  "/film-seasons/:id/translations/:locale",
  requirePermission("film:write", "content:translate"),
  async (req, res) => {
    const body = z
      .object({
        title: z.string().trim().min(1).max(200),
        description: z.string().trim().max(2000).nullable().optional(),
      })
      .safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());

    const { data: season } = await supabaseAdmin
      .from("film_seasons")
      .select("id")
      .eq("id", req.params.id)
      .maybeSingle();
    if (!season) return res.status(404).json({ message: "Season not found" });

    const { data, error } = await supabaseAdmin
      .from("film_season_translations")
      .upsert(
        { season_id: season.id, locale: req.params.locale, ...body.data },
        { onConflict: "season_id,locale" }
      )
      .select()
      .single();
    if (error) return res.status(400).json({ message: error.message });
    res.json(data);
  }
);

router.delete(
  "/film-seasons/:id/translations/:locale",
  requirePermission("film:write"),
  async (req, res) => {
    const { error } = await supabaseAdmin
      .from("film_season_translations")
      .delete()
      .eq("season_id", req.params.id)
      .eq("locale", req.params.locale);
    if (error) return res.status(400).json({ message: error.message });
    res.status(204).send();
  }
);

export default router;
