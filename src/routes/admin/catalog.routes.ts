import { Router } from "express";
import { z } from "zod";
import { supabaseAdmin } from "../../config/supabase";
import { HttpError } from "../../middleware/error";
import { uuidParam } from "../../middleware/validate";
import { paging } from "../../utils/paging";
import { deleteMediaAsset } from "../../services/media.service";
import { requirePermission } from "../../middleware/auth";

const router = Router();
router.param("id", uuidParam);

/* ---- schemas (no .default(): the database supplies 'draft') ---- */
const slug = z
  .string()
  .regex(
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
    "lowercase letters, numbers and hyphens only"
  );
const status = z.enum(["draft", "published"]);
const url = z.string().url();
const uuid = z.string().uuid();

const categorySchema = z.object({ name: z.string().min(1), slug });

const videoSchema = z.object({
  title: z.string().min(1),
  slug,
  description: z.string().optional(),
  thumbnail_url: url.optional(),
  duration_seconds: z.number().int().positive().optional(),
  release_year: z.number().int().min(1888).max(2100).optional(),
  maturity_rating: z.string().max(10).optional(),
  media_asset_id: uuid.optional(),
  status: status.optional(),
});

const seriesSchema = z.object({
  title: z.string().min(1),
  slug,
  description: z.string().optional(),
  poster_url: url.optional(),
  banner_url: url.optional(),
  release_year: z.number().int().min(1888).max(2100).optional(),
  maturity_rating: z.string().max(10).optional(),
  status: status.optional(),
});

const seasonSchema = z.object({
  series_id: uuid,
  season_number: z.number().int().positive(),
  title: z.string().optional(),
});

const episodeSchema = z.object({
  season_id: uuid,
  episode_number: z.number().int().positive(),
  title: z.string().min(1),
  description: z.string().optional(),
  thumbnail_url: url.optional(),
  duration_seconds: z.number().int().positive().optional(),
  media_asset_id: uuid.optional(),
  status: status.optional(),
});

/* ---- helpers ---- */
type Join = { table: string; fk: string };

async function setCategories(join: Join, id: string, ids: string[]) {
  await supabaseAdmin.from(join.table).delete().eq(join.fk, id);
  if (ids.length) {
    const rows = ids.map((category_id) => ({ [join.fk]: id, category_id }));
    const { error } = await supabaseAdmin.from(join.table).insert(rows);
    if (error) throw error;
  }
}

async function assertPublishable(mediaId?: string | null) {
  if (!mediaId) throw new HttpError(400, "Attach a video before publishing");
  const { data } = await supabaseAdmin
    .from("media_assets")
    .select("status")
    .eq("id", mediaId)
    .maybeSingle();
  if (data?.status !== "ready")
    throw new HttpError(
      400,
      "Video is not ready yet, so it cannot be published"
    );
}

/* ---- CRUD generator ---- */
type CrudOpts = {
  path: string;
  table: string;
  schema: z.ZodObject<any>;
  detail?: string; // select string for GET one
  parent?: string; // optional list filter, e.g. ?series_id=
  join?: Join; // category join table
  hasMedia?: boolean; // videos and episodes
};

function crud({
  path,
  table,
  schema,
  detail = "*",
  parent,
  join,
  hasMedia,
}: CrudOpts) {
  const full = join
    ? schema.extend({ category_ids: z.array(z.string().uuid()).optional() })
    : schema;

  router.get(path, async (req, res) => {
    const { page, limit, from } = paging(req.query);
    let q = supabaseAdmin
      .from(table)
      .select("*", { count: "exact" })
      .order("created_at", { ascending: false })
      .range(from, from + limit - 1);
    const filter = parent && req.query[parent];
    if (typeof filter === "string") q = q.eq(parent!, filter);
    const { data, error, count } = await q;
    if (error) throw error;
    res.json({ page, limit, total: count, items: data });
  });

  router.get(`${path}/:id`, async (req, res) => {
    const { data, error } = await supabaseAdmin
      .from(table)
      .select(detail)
      .eq("id", req.params.id)
      .maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ message: "Not found" });
    res.json(data);
  });

  router.post(path, requirePermission("film:write"), async (req, res) => {
    const parsed = full.safeParse(req.body);
    if (!parsed.success) return res.status(400).json(parsed.error.flatten());
    const { category_ids, ...fields } = parsed.data as any;

    if (hasMedia && fields.status === "published")
      await assertPublishable(fields.media_asset_id);

    const { data, error } = await supabaseAdmin
      .from(table)
      .insert(fields)
      .select()
      .single();
    if (error) return res.status(400).json({ message: error.message });
    if (join && category_ids) await setCategories(join, data.id, category_ids);
    res.status(201).json(data);
  });

  router.patch(
    `${path}/:id`,
    requirePermission("film:write"),
    async (req, res) => {
      const parsed = full.partial().safeParse(req.body);
      if (!parsed.success) return res.status(400).json(parsed.error.flatten());
      const { category_ids, ...fields } = parsed.data as any;

      const { data: existing } = await supabaseAdmin
        .from(table)
        .select("*")
        .eq("id", req.params.id)
        .maybeSingle();
      if (!existing) return res.status(404).json({ message: "Not found" });

      if (hasMedia) {
        const next = { ...existing, ...fields };
        if (next.status === "published")
          await assertPublishable(next.media_asset_id);
      }

      let row = existing;
      if (Object.keys(fields).length) {
        const { data, error } = await supabaseAdmin
          .from(table)
          .update(fields)
          .eq("id", existing.id)
          .select()
          .single();
        if (error) return res.status(400).json({ message: error.message });
        row = data;
      }
      if (join && category_ids) await setCategories(join, row.id, category_ids);
      res.json(row);
    }
  );

  router.delete(
    `${path}/:id`,
    requirePermission("film:write"),
    async (req, res) => {
      const { data: existing } = await supabaseAdmin
        .from(table)
        .select("*")
        .eq("id", req.params.id)
        .maybeSingle();
      if (!existing) return res.status(404).json({ message: "Not found" });

      const { error } = await supabaseAdmin
        .from(table)
        .delete()
        .eq("id", existing.id);
      if (error) return res.status(400).json({ message: error.message });
      if (hasMedia) await deleteMediaAsset(existing.media_asset_id);
      res.status(204).send();
    }
  );
}

crud({ path: "/categories", table: "categories", schema: categorySchema });

crud({
  path: "/videos",
  table: "videos",
  schema: videoSchema,
  hasMedia: true,
  join: { table: "video_categories", fk: "video_id" },
  detail:
    "*, categories:video_categories(category:categories(id,name,slug)), media:media_assets(status,duration_seconds)",
});

crud({
  path: "/series",
  table: "series",
  schema: seriesSchema,
  join: { table: "series_categories", fk: "series_id" },
  detail:
    "*, categories:series_categories(category:categories(id,name,slug)), seasons(*, episodes(*))",
});

crud({
  path: "/seasons",
  table: "seasons",
  schema: seasonSchema,
  parent: "series_id",
});

crud({
  path: "/episodes",
  table: "episodes",
  schema: episodeSchema,
  hasMedia: true,
  parent: "season_id",
  detail: "*, media:media_assets(status,duration_seconds)",
});

export default router;
