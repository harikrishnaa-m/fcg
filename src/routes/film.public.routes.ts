import { Router } from "express";
import { z } from "zod";
import { rateLimit } from "express-rate-limit";
import { supabaseAdmin } from "../config/supabase";
import { AuthRequest, requireAuth } from "../middleware/auth";
import { uuidParam } from "../middleware/validate";
import { LOCALES, presentItem } from "../services/content.service";
import { LOCALE_LABELS } from "../services/subtitles.service";
import {
  BIG,
  FILM_SELECT,
  SLUG_RE,
  UUID_RE,
  filmCard,
  filmCompleteness,
  filmText,
  filmVisible,
  findFilm,
  inChunks,
  liveItems,
  loadCast,
  loadScenes,
  personView,
  sceneView,
  uiCompleteness,
  visibleReleasedFilmIds,
} from "../services/film.service";
import { formatTimecode } from "../utils/time24";

const router = Router();
router.param("id", (_req, res, next, value) =>
  UUID_RE.test(value) || SLUG_RE.test(value)
    ? next()
    : res.status(400).json({ message: "Invalid id or slug" })
);
router.param("topicId", uuidParam);

const localeQuery = z.object({ locale: z.enum(LOCALES).default("en") });
const ITEM =
  "id,type,video_id,scene_id,meta,translations:content_translations(locale,live_version_id)";

/* ---------- languages ---------- */

// the interface languages that are complete. Open, so the sign-in screen can use it.
router.get("/languages", async (_req, res) => {
  const ui = await uiCompleteness();
  res.set("Cache-Control", "public, max-age=60");
  res.json({
    default: "en",
    languages: LOCALES.filter((l) => ui[l].complete).map((l) => ({
      locale: l,
      label: LOCALE_LABELS[l] ?? l,
    })),
  });
});

async function languagesOf(film: any) {
  const langs = await filmCompleteness(film, await uiCompleteness());
  const available = langs
    .filter((l) => l.complete)
    .map((l) => l.locale as string);
  return {
    available,
    default: available.includes("en") ? "en" : available[0] ?? null,
  };
}

/* ---------- home (V1) ---------- */

router.get("/home", requireAuth, async (req, res) => {
  const q = localeQuery.safeParse(req.query);
  if (!q.success) return res.status(400).json(q.error.flatten());
  const { locale } = q.data;

  const [filmsRes, seasonsRes, ui] = await Promise.all([
    filmVisible(supabaseAdmin.from("videos").select(FILM_SELECT))
      .order("season_order", { ascending: true, nullsFirst: false })
      .order("created_at"),
    supabaseAdmin
      .from("film_seasons")
      .select(
        "id,slug,number,title,translations:film_season_translations(locale,title,description)"
      )
      .eq("status", "published")
      .order("sort_order")
      .order("number"),
    uiCompleteness(),
  ]);
  if (filmsRes.error) throw filmsRes.error;
  if (seasonsRes.error) throw seasonsRes.error;

  const films = (filmsRes.data ?? []) as any[];
  const featured = films.find((f) => f.featured) ?? null;

  const seasons = (seasonsRes.data ?? []).map((s: any) => {
    const t =
      s.translations.find((x: any) => x.locale === locale) ??
      s.translations.find((x: any) => x.locale === "en");
    return {
      id: s.id,
      slug: s.slug,
      number: s.number,
      title: t?.title ?? s.title,
      description: t?.description ?? null,
      // films: films
      //   .filter((f) => f.film_season_id === s.id)
      //   .sort((a, b) => (a.item.anchor_ms ?? BIG) - (b.item.anchor_ms ?? BIG))
      //   .map((c) => ({
      //     id: c.item.id,
      //     kind: presentItem(c.item).card?.kind ?? null,
      //     appears_at:
      //       c.item.anchor_ms == null ? null : formatTimecode(c.item.anchor_ms),
      //     anchor_ms: c.item.anchor_ms,
      //     title: c.data.title ?? null,
      //     subtitle: c.data.subtitle ?? null,
      //     locale: c.locale,
      //     fallback: c.fallback,
      //   })),
      films: films
        .filter((f) => f.film_season_id === s.id)
        .map((f) => filmCard(f, locale)),
    };
  });

  const filmIds = films.map((f) => f.id as string);
  const releasedIds = films
    .filter((f) => f.release_status === "released")
    .map((f) => f.id as string);

  // people: cast of the listed films
  const castRows = await inChunks(filmIds, (c) =>
    supabaseAdmin
      .from("film_cast")
      .select("person_id,billing_order")
      .in("video_id", c)
  );
  const personIds = [
    ...new Set(castRows.map((r) => r.person_id as string)),
  ].slice(0, 24);
  const personItems = await inChunks(personIds, (c) =>
    supabaseAdmin.from("content_items").select(ITEM).in("id", c)
  );
  const people = (await liveItems(personItems, locale)).map(personView);

  // topics (global)
  const topicRes = await supabaseAdmin
    .from("content_items")
    .select(ITEM)
    .eq("type", "topic")
    .order("created_at")
    .limit(24);
  if (topicRes.error) throw topicRes.error;
  const topics = (await liveItems(topicRes.data ?? [], locale)).map((x) => ({
    id: x.item.id,
    name: x.data.name ?? null,
    summary: x.data.summary ?? null,
  }));

  // group study content of released films
  const studyItems = await inChunks(releasedIds, (c) =>
    supabaseAdmin
      .from("content_items")
      .select(ITEM)
      .eq("type", "group")
      .in("video_id", c)
  );
  const study = (await liveItems(studyItems.slice(0, 12), locale)).map((x) => ({
    id: x.item.id,
    film_id: x.item.video_id,
    scene_id: x.item.scene_id,
    name: x.data.name ?? null,
    description: x.data.description ?? null,
    prompts: x.data.prompts ?? [],
  }));

  // scenes of the featured film
  const featuredScenes =
    featured && featured.release_status === "released"
      ? await loadScenes(featured.id, locale)
      : [];

  res.json({
    locale,
    ui_languages: LOCALES.filter((l) => ui[l].complete),
    featured: featured ? filmCard(featured, locale) : null,
    seasons,
    people,
    scenes: {
      film: featured
        ? { id: featured.id, title: filmText(featured, locale).title }
        : null,
      total: featuredScenes.length,
      items: featuredScenes.slice(0, 12),
    },
    topics,
    study,
  });
});

/* ---------- film page (V2, V3) ---------- */

async function topicsOfFilm(filmId: string, locale: string) {
  const { data: cards } = await supabaseAdmin
    .from("content_items")
    .select("id")
    .eq("video_id", filmId)
    .eq("type", "card");
  const cardIds = (cards ?? []).map((c: any) => c.id as string);
  const links = await inChunks(cardIds, (c) =>
    supabaseAdmin
      .from("content_links")
      .select("from_id")
      .in("to_id", c)
      .eq("kind", "member")
  );
  const topicIds = [...new Set(links.map((l) => l.from_id as string))];
  const items = await inChunks(topicIds, (c) =>
    supabaseAdmin
      .from("content_items")
      .select(ITEM)
      .in("id", c)
      .eq("type", "topic")
  );
  return (await liveItems(items, locale)).map((x) => ({
    id: x.item.id,
    name: x.data.name ?? null,
    summary: x.data.summary ?? null,
  }));
}

router.get("/films/:id", requireAuth, async (req, res) => {
  const q = localeQuery.safeParse(req.query);
  if (!q.success) return res.status(400).json(q.error.flatten());
  const { locale } = q.data;

  const film = await findFilm(req.params.id, { visibleOnly: true });
  if (!film) return res.status(404).json({ message: "Film not found" });

  const released = film.release_status === "released";
  const t = filmText(film, locale);
  const [cast, scenes, topics, languages] = await Promise.all([
    loadCast(film.id, locale),
    released ? loadScenes(film.id, locale) : Promise.resolve([]),
    released ? topicsOfFilm(film.id, locale) : Promise.resolve([]),
    languagesOf(film),
  ]);

  res.json({
    ...filmCard(film, locale),
    locale: t.locale,
    requested_locale: locale,
    synopsis: t.synopsis,
    timeline_label: t.timeline_label,
    cast,
    scenes, // empty while In the Making
    topics, // empty while In the Making
    languages: {
      ...languages,
      requested_available: languages.available.includes(locale),
    },
  });
});

router.get("/films/:id/languages", requireAuth, async (req, res) => {
  const film = await findFilm(req.params.id, { visibleOnly: true });
  if (!film) return res.status(404).json({ message: "Film not found" });
  const l = await languagesOf(film);
  res.json({
    default: l.default,
    languages: l.available.map((locale) => ({
      locale,
      label: LOCALE_LABELS[locale] ?? locale,
    })),
  });
});

/* ---------- Group Mode (V13) ---------- */

router.get("/films/:id/study", requireAuth, async (req, res) => {
  const q = localeQuery.safeParse(req.query);
  if (!q.success) return res.status(400).json(q.error.flatten());
  const { locale } = q.data;

  const film = await findFilm(req.params.id, { visibleOnly: true });
  if (!film) return res.status(404).json({ message: "Film not found" });
  if (film.release_status !== "released")
    return res.status(409).json({
      message: "Study content is available once the film is released",
    });

  const [scenes, itemsRes] = await Promise.all([
    supabaseAdmin
      .from("scenes")
      .select("id,start_ms,end_ms,titles:scene_translations(locale,title)")
      .eq("video_id", film.id)
      .order("start_ms"),
    supabaseAdmin
      .from("content_items")
      .select(ITEM)
      .eq("video_id", film.id)
      .eq("type", "group")
      .order("sort_order")
      .order("created_at"),
  ]);
  if (scenes.error) throw scenes.error;
  if (itemsRes.error) throw itemsRes.error;

  const groups = (await liveItems(itemsRes.data ?? [], locale)).map((x) => ({
    id: x.item.id as string,
    scene_id: x.item.scene_id as string | null,
    name: x.data.name ?? null,
    description: x.data.description ?? null,
    prompts: (x.data.prompts ?? []) as string[],
  }));

  res.json({
    film: filmCard(film, locale),
    locale,
    general: groups.filter((g) => !g.scene_id),
    scenes: (scenes.data ?? []).map((s: any, i: number) => ({
      scene: sceneView(s, i, locale),
      groups: groups.filter((g) => g.scene_id === s.id),
    })),
  });
});

/* ---------- season page with timeline (V10) ---------- */

router.get("/film-seasons/:id", requireAuth, async (req, res) => {
  const q = localeQuery.safeParse(req.query);
  if (!q.success) return res.status(400).json(q.error.flatten());
  const { locale } = q.data;

  let sq: any = supabaseAdmin
    .from("film_seasons")
    .select(
      "id,slug,number,title,translations:film_season_translations(locale,title,description)"
    )
    .eq("status", "published");
  sq = UUID_RE.test(req.params.id)
    ? sq.eq("id", req.params.id)
    : sq.eq("slug", req.params.id);
  const { data: season, error } = await sq.maybeSingle();
  if (error) throw error;
  if (!season) return res.status(404).json({ message: "Season not found" });

  const { data, error: fe } = await filmVisible(
    supabaseAdmin.from("videos").select(FILM_SELECT)
  )
    .eq("film_season_id", season.id)
    .order("season_order", { ascending: true, nullsFirst: false })
    .order("created_at");
  if (fe) throw fe;
  const films = (data ?? []) as any[];

  const t =
    season.translations.find((x: any) => x.locale === locale) ??
    season.translations.find((x: any) => x.locale === "en");
  res.json({
    id: season.id,
    slug: season.slug,
    number: season.number,
    title: t?.title ?? season.title,
    description: t?.description ?? null,
    locale,
    films: films.map((f) => filmCard(f, locale)),
    timeline: films.map((f, i) => ({
      order: i + 1,
      film_id: f.id,
      title: filmText(f, locale).title,
      label: filmText(f, locale).timeline_label,
      status: f.release_status,
      release_date: f.release_date ?? null,
    })),
  });
});

/* ---------- topics across films (V11) ---------- */

router.get("/topics", requireAuth, async (req, res) => {
  const q = localeQuery.safeParse(req.query);
  if (!q.success) return res.status(400).json(q.error.flatten());
  const { locale } = q.data;

  const tr = await supabaseAdmin
    .from("content_items")
    .select(ITEM)
    .eq("type", "topic")
    .order("created_at")
    .limit(500);
  if (tr.error) throw tr.error;
  const topics = await liveItems(tr.data ?? [], locale);
  const topicIds = topics.map((x) => x.item.id as string);

  const links = await inChunks(topicIds, (c) =>
    supabaseAdmin
      .from("content_links")
      .select("from_id,to_id")
      .in("from_id", c)
      .eq("kind", "member")
  );
  const cardIds = [...new Set(links.map((l) => l.to_id as string))];
  const cardRows = await inChunks(cardIds, (c) =>
    supabaseAdmin
      .from("content_items")
      .select(ITEM)
      .in("id", c)
      .eq("type", "card")
  );
  const released = await visibleReleasedFilmIds();
  const filmOf = new Map(
    (await liveItems(cardRows, locale))
      .filter((c) => released.has(c.item.video_id))
      .map((c) => [c.item.id as string, c.item.video_id as string])
  );

  res.json({
    locale,
    items: topics.map((x) => {
      const mine = links.filter(
        (l) => l.from_id === x.item.id && filmOf.has(l.to_id)
      );
      return {
        id: x.item.id,
        name: x.data.name ?? null,
        summary: x.data.summary ?? null,
        fallback: x.fallback,
        card_count: mine.length,
        film_count: new Set(mine.map((l) => filmOf.get(l.to_id))).size,
      };
    }),
  });
});

router.get("/topics/:topicId", requireAuth, async (req, res) => {
  const q = localeQuery.safeParse(req.query);
  if (!q.success) return res.status(400).json(q.error.flatten());
  const { locale } = q.data;

  const { data: row, error } = await supabaseAdmin
    .from("content_items")
    .select(ITEM)
    .eq("id", req.params.topicId)
    .eq("type", "topic")
    .maybeSingle();
  if (error) throw error;
  const topic = row ? (await liveItems([row], locale))[0] : null;
  if (!topic) return res.status(404).json({ message: "Topic not found" });

  const links = await inChunks([topic.item.id], (c) =>
    supabaseAdmin
      .from("content_links")
      .select("to_id")
      .in("from_id", c)
      .eq("kind", "member")
  );
  const cardRows = await inChunks(
    links.map((l) => l.to_id as string),
    (c) =>
      supabaseAdmin
        .from("content_items")
        .select(
          `*, card:cards(*), translations:content_translations(locale,live_version_id)`
        )
        .in("id", c)
        .eq("type", "card")
  );

  const released = await visibleReleasedFilmIds();
  const cards = (await liveItems(cardRows, locale)).filter((c) =>
    released.has(c.item.video_id)
  );
  const filmIds = [...new Set(cards.map((c) => c.item.video_id as string))];
  const filmRows = await inChunks(filmIds, (c) =>
    filmVisible(supabaseAdmin.from("videos").select(FILM_SELECT)).in("id", c)
  );

  res.json({
    locale,
    topic: {
      id: topic.item.id,
      name: topic.data.name ?? null,
      summary: topic.data.summary ?? null,
      body: topic.data.body ?? "",
    },
    films: filmRows
      .sort((a, b) => (a.season_order ?? BIG) - (b.season_order ?? BIG))
      .map((f) => ({
        film: filmCard(f, locale),
        cards: cards
          .filter((c) => c.item.video_id === f.id)
          .sort((a, b) => (a.item.anchor_ms ?? BIG) - (b.item.anchor_ms ?? BIG))
          .map((c) => ({
            id: c.item.id,
            kind: presentItem(c.item).card?.kind ?? null,
            appears_at:
              c.item.anchor_ms == null
                ? null
                : formatTimecode(c.item.anchor_ms),
            anchor_ms: c.item.anchor_ms,
            title: c.data.title ?? null,
            subtitle: c.data.subtitle ?? null,
            locale: c.locale,
            fallback: c.fallback,
          })),
      })),
  });
});

/* ---------- Continue Watching (V12) ---------- */

const progressLimit = rateLimit({
  windowMs: 60_000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: any) => req.user?.id ?? "anonymous",
  message: { message: "Too many progress updates. Slow down." },
});

router.get("/continue-watching", requireAuth, async (req: AuthRequest, res) => {
  const q = localeQuery.safeParse(req.query);
  if (!q.success) return res.status(400).json(q.error.flatten());
  const { locale } = q.data;

  const { data: rows, error } = await supabaseAdmin
    .from("watch_progress")
    .select("video_id,position_ms,duration_ms,updated_at")
    .eq("user_id", req.user!.id)
    .eq("completed", false)
    .gt("position_ms", 5000)
    .order("updated_at", { ascending: false })
    .limit(20);
  if (error) throw error;

  const films = await inChunks(
    (rows ?? []).map((r: any) => r.video_id as string),
    (c) =>
      filmVisible(supabaseAdmin.from("videos").select(FILM_SELECT))
        .in("id", c)
        .eq("release_status", "released")
  );
  const byId = new Map(films.map((f) => [f.id as string, f]));

  res.json({
    items: (rows ?? []).flatMap((r: any) => {
      const f = byId.get(r.video_id);
      return f
        ? [
            {
              film: filmCard(f, locale),
              position_ms: r.position_ms,
              duration_ms: r.duration_ms,
              percent: r.duration_ms
                ? Math.min(
                    100,
                    Math.round((r.position_ms / r.duration_ms) * 100)
                  )
                : null,
              updated_at: r.updated_at,
            },
          ]
        : [];
    }),
  });
});

router.get(
  "/films/:id/progress",
  requireAuth,
  async (req: AuthRequest, res) => {
    const film = await findFilm(req.params.id, { visibleOnly: true });
    if (!film) return res.status(404).json({ message: "Film not found" });
    const { data } = await supabaseAdmin
      .from("watch_progress")
      .select("position_ms,duration_ms,completed,updated_at")
      .eq("user_id", req.user!.id)
      .eq("video_id", film.id)
      .maybeSingle();
    res.json(
      data ?? {
        position_ms: 0,
        duration_ms: null,
        completed: false,
        updated_at: null,
      }
    );
  }
);

router.put(
  "/films/:id/progress",
  requireAuth,
  progressLimit,
  async (req: AuthRequest, res) => {
    const body = z
      .object({
        position_ms: z.number().int().min(0),
        duration_ms: z.number().int().min(1).optional(),
        completed: z.boolean().optional(),
      })
      .safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());

    const film = await findFilm(req.params.id, { visibleOnly: true });
    if (!film) return res.status(404).json({ message: "Film not found" });
    if (!filmCard(film, "en").can_play)
      return res
        .status(409)
        .json({ message: "This film cannot be played yet" });

    const duration: number | null =
      body.data.duration_ms ?? film.runtime_ms ?? null;
    const position = duration
      ? Math.min(body.data.position_ms, duration)
      : body.data.position_ms;
    const completed =
      body.data.completed === true ||
      (!!duration && position >= duration * 0.95);

    const { error } = await supabaseAdmin.from("watch_progress").upsert(
      {
        user_id: req.user!.id,
        video_id: film.id,
        position_ms: completed ? 0 : position,
        duration_ms: duration,
        completed,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "user_id,video_id" }
    );
    if (error) throw error;
    res.json({
      position_ms: completed ? 0 : position,
      duration_ms: duration,
      completed,
    });
  }
);

router.delete(
  "/films/:id/progress",
  requireAuth,
  async (req: AuthRequest, res) => {
    const film = await findFilm(req.params.id, { visibleOnly: false });
    if (!film) return res.status(404).json({ message: "Film not found" });
    const { error } = await supabaseAdmin
      .from("watch_progress")
      .delete()
      .eq("user_id", req.user!.id)
      .eq("video_id", film.id);
    if (error) throw error;
    res.status(204).send();
  }
);

export default router;
