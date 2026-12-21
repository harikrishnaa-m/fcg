import { Router } from "express";
import { z } from "zod";
import { supabaseAdmin } from "../config/supabase";
import { requireAuth } from "../middleware/auth";
import { uuidParam } from "../middleware/validate";
import {
  CONTENT_TYPES,
  LOCALES,
  pickLocale,
  pickTranslation,
  presentItem,
  versionsByIds,
} from "../services/content.service";
import { LOCALE_LABELS } from "../services/subtitles.service";

const router = Router();
router.param("id", uuidParam);

/* UI text for one language, English fills any gaps. Public, so login screens can use it. */
router.get("/ui-text", async (req, res) => {
  const locale = pickLocale(req.query.locale);
  const { data, error } = await supabaseAdmin
    .from("content_items")
    .select("key, translations:content_translations(locale, live_version_id)")
    .eq("type", "ui_text")
    .not("key", "is", null);
  if (error) throw error;

  const chosen = (data ?? [])
    .map((i: any) => {
      const p = pickTranslation(i.translations, locale, "live");
      return p
        ? {
            key: i.key as string,
            locale: p.locale,
            version: p.t.live_version_id as string,
          }
        : null;
    })
    .filter(Boolean) as { key: string; locale: string; version: string }[];

  const versions = await versionsByIds(chosen.map((c) => c.version));
  const strings: Record<string, string> = {};
  const fallback_keys: string[] = [];
  for (const c of chosen) {
    const v = versions.get(c.version);
    if (!v) continue;
    strings[c.key] = v.data.value;
    if (c.locale !== locale) fallback_keys.push(c.key);
  }
  res.set("Cache-Control", "public, max-age=60");
  res.json({ locale, strings, fallback_keys });
});

async function liveContent(videoId: string, locale: string, type?: string) {
  let q = supabaseAdmin
    .from("content_items")
    .select(
      "*, card:cards(*), translations:content_translations(locale, live_version_id)"
    )
    .eq("video_id", videoId)
    .order("anchor_ms", { ascending: true, nullsFirst: false })
    .order("sort_order")
    .order("created_at");
  if (type) q = q.eq("type", type);
  const { data, error } = await q;
  if (error) throw error;

  const picked = (data ?? [])
    .map((i: any) => {
      const p = pickTranslation(i.translations, locale, "live");
      return p ? { item: i, p } : null;
    })
    .filter(Boolean) as {
    item: any;
    p: NonNullable<ReturnType<typeof pickTranslation>>;
  }[];

  const versions = await versionsByIds(
    picked.map((x) => x.p.t.live_version_id)
  );
  const ids = picked.map((x) => x.item.id);
  const links = ids.length
    ? (
        await supabaseAdmin
          .from("content_links")
          .select("from_id,to_id,kind")
          .in("from_id", ids)
      ).data ?? []
    : [];

  return picked.map(({ item, p }) => ({
    ...presentItem(item),
    locale: p.locale,
    fallback: p.fallback,
    ...(versions.get(p.t.live_version_id)?.data ?? {}),
    links: links
      .filter((l: any) => l.from_id === item.id && ids.includes(l.to_id))
      .map((l: any) => ({ to_id: l.to_id, kind: l.kind })),
  }));
}

async function publishedVideo(id: string) {
  const { data } = await supabaseAdmin
    .from("videos")
    .select("id")
    .eq("id", id)
    .eq("status", "published")
    .maybeSingle();
  return data;
}

router.get("/videos/:id/content", requireAuth, async (req, res) => {
  const type = z.enum(CONTENT_TYPES).optional().safeParse(req.query.type);
  if (!type.success)
    return res
      .status(400)
      .json({ message: `type must be one of: ${CONTENT_TYPES.join(", ")}` });
  if (!(await publishedVideo(req.params.id)))
    return res.status(404).json({ message: "Video not found" });
  res.json(
    await liveContent(req.params.id, pickLocale(req.query.locale), type.data)
  );
});

router.get("/videos/:id/cards", requireAuth, async (req, res) => {
  if (!(await publishedVideo(req.params.id)))
    return res.status(404).json({ message: "Video not found" });
  res.json(
    await liveContent(req.params.id, pickLocale(req.query.locale), "card")
  );
});

// the subtitle menu for the player
router.get("/videos/:id/subtitles", requireAuth, async (req, res) => {
  if (!(await publishedVideo(req.params.id)))
    return res.status(404).json({ message: "Video not found" });

  const { data, error } = await supabaseAdmin
    .from("subtitle_tracks")
    .select("locale,published_at")
    .eq("video_id", req.params.id)
    .not("published_vtt", "is", null);
  if (error) throw error;

  res.json(
    (data ?? []).map((t: any) => ({
      locale: t.locale,
      label: LOCALE_LABELS[t.locale] ?? t.locale,
      kind: "subtitles",
      default: t.locale === "en",
      url: `/api/videos/${req.params.id}/subtitles/${t.locale}/vtt`,
    }))
  );
});

// the published WebVTT file for one language
router.get(
  "/videos/:id/subtitles/:locale/vtt",
  requireAuth,
  async (req, res) => {
    if (!(LOCALES as readonly string[]).includes(req.params.locale))
      return res
        .status(400)
        .json({ message: `locale must be one of: ${LOCALES.join(", ")}` });
    if (!(await publishedVideo(req.params.id)))
      return res.status(404).json({ message: "Video not found" });

    const { data } = await supabaseAdmin
      .from("subtitle_tracks")
      .select("published_vtt")
      .eq("video_id", req.params.id)
      .eq("locale", req.params.locale)
      .maybeSingle();
    if (!data?.published_vtt)
      return res.status(404).json({ message: "No subtitles in this language" });

    res
      .set("Content-Type", "text/vtt; charset=utf-8")
      .set("Cache-Control", "private, max-age=60")
      .send(data.published_vtt);
  }
);

export default router;
