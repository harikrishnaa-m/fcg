import { Router } from "express";
import { z } from "zod";
import { supabaseAdmin } from "../../config/supabase";
import { uuidParam } from "../../middleware/validate";
import {
  CONTENT_TYPES,
  LOCALES,
  pickTranslation,
  presentItem,
  translationState,
  versionsByIds,
} from "../../services/content.service";

const router = Router();
router.param("id", uuidParam);
router.param("videoId", uuidParam);

const query = z.object({
  locale: z.enum(LOCALES).default("en"),
  source: z.enum(["working", "live"]).default("working"), // working = what is being edited, live = what viewers see
  type: z.enum(CONTENT_TYPES).optional(),
});

const SELECT =
  "*, card:cards(*), translations:content_translations(id,locale,status,current_version_id,live_version_id)";

// one item in any language
router.get("/preview/content/:id", async (req, res) => {
  const q = query.safeParse(req.query);
  if (!q.success) return res.status(400).json(q.error.flatten());
  const { locale, source } = q.data;

  const { data: item, error } = await supabaseAdmin
    .from("content_items")
    .select(SELECT)
    .eq("id", req.params.id)
    .maybeSingle();
  if (error) throw error;
  if (!item) return res.status(404).json({ message: "Not found" });

  const pick = pickTranslation(item.translations, locale, source);
  const ver = pick
    ? (await versionsByIds([pick.t[pick.field]])).get(pick.t[pick.field])
    : null;

  res.json({
    item: presentItem(item),
    source,
    requested_locale: locale,
    locale: pick?.locale ?? null,
    fallback_used: pick?.fallback ?? false,
    state: pick ? translationState(pick.t) : null,
    version_no: ver?.version_no ?? null,
    data: ver?.data ?? null,
    available_locales: item.translations.map((t: any) => ({
      locale: t.locale,
      status: t.status,
      state: translationState(t),
      has_live: !!t.live_version_id,
    })),
    all_locales: LOCALES,
  });
});

// a whole film in any language, in film order, with per-language coverage for the switcher
router.get("/preview/videos/:videoId", async (req, res) => {
  const q = query.safeParse(req.query);
  if (!q.success) return res.status(400).json(q.error.flatten());
  const { locale, source, type } = q.data;

  let items = supabaseAdmin
    .from("content_items")
    .select(SELECT)
    .eq("video_id", req.params.videoId)
    .order("anchor_seconds", { ascending: true, nullsFirst: false })
    .order("sort_order")
    .order("created_at");
  if (type) items = items.eq("type", type);
  const { data, error } = await items;
  if (error) throw error;

  const list = data ?? [];
  const picks = list.map((i: any) =>
    pickTranslation(i.translations, locale, source)
  );
  const versions = await versionsByIds(
    picks.map((p) => (p ? p.t[p.field] : null))
  );
  const field = source === "live" ? "live_version_id" : "current_version_id";

  res.json({
    source,
    requested_locale: locale,
    coverage: Object.fromEntries(
      LOCALES.map((l) => [
        l,
        {
          translated: list.filter((i: any) =>
            i.translations.some((t: any) => t.locale === l && t[field])
          ).length,
          total: list.length,
        },
      ])
    ),
    items: list.map((i: any, idx: number) => {
      const p = picks[idx];
      return {
        ...presentItem(i),
        locale: p?.locale ?? null,
        fallback_used: p?.fallback ?? false,
        state: p ? translationState(p.t) : null,
        data: p ? versions.get(p.t[p.field])?.data ?? null : null,
      };
    }),
  });
});

export default router;
