import { supabaseAdmin } from "../config/supabase";
import { LOCALES, pickTranslation, versionsByIds } from "./content.service";
import { formatTimecode } from "../utils/time24";

export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const BIG = Number.MAX_SAFE_INTEGER;

export const FILM_SELECT =
  "id,slug,title,status,thumbnail_url,release_status,release_date,runtime_ms,featured,listed," +
  "film_season_id,season_order,media_asset_id," +
  "translations:film_translations(locale,title,tagline,synopsis,timeline_label)";

/* viewers see a film when it is listed and either still In the Making or published */
export const filmVisible = (q: any) =>
  q
    .eq("listed", true)
    .or("release_status.eq.in_the_making,status.eq.published");

// long id lists are sent in chunks so the request address stays short
export async function inChunks(
  ids: string[],
  run: (chunk: string[]) => PromiseLike<any>
): Promise<any[]> {
  const out: any[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await run(ids.slice(i, i + 100));
    if (error) throw error;
    out.push(...(data ?? []));
  }
  return out;
}

export async function findFilm(
  idOrSlug: string,
  opts: { visibleOnly: boolean }
) {
  let q: any = supabaseAdmin.from("videos").select(FILM_SELECT);
  q = UUID_RE.test(idOrSlug) ? q.eq("id", idOrSlug) : q.eq("slug", idOrSlug);
  if (opts.visibleOnly) q = filmVisible(q);
  const { data, error } = await q.maybeSingle();
  if (error) throw error;
  return data as any;
}

export async function visibleReleasedFilmIds(): Promise<Set<string>> {
  const { data, error } = await filmVisible(
    supabaseAdmin.from("videos").select("id")
  ).eq("release_status", "released");
  if (error) throw error;
  return new Set((data ?? []).map((v: any) => v.id as string));
}

/* ---------- film text and cards ---------- */

export function filmText(v: any, locale: string) {
  const list: any[] = v.translations ?? [];
  const t =
    list.find((x) => x.locale === locale) ??
    list.find((x) => x.locale === "en");
  return {
    locale: (t?.locale as string | undefined) ?? "en",
    title: (t?.title as string | undefined) ?? (v.title as string),
    tagline: (t?.tagline as string | null | undefined) ?? null,
    synopsis: (t?.synopsis as string | null | undefined) ?? null,
    timeline_label: (t?.timeline_label as string | null | undefined) ?? null,
  };
}

/* the one place that decides what a viewer may know about a film */
export function filmCard(v: any, locale: string) {
  const released = v.release_status === "released";
  const t = filmText(v, locale);
  return {
    id: v.id,
    slug: v.slug,
    title: t.title,
    tagline: t.tagline,
    poster_url: v.thumbnail_url ?? null,
    status: v.release_status as string,
    in_the_making: !released,
    release_date: v.release_date ?? null, // only confirmed dates are ever stored
    runtime_ms: released ? v.runtime_ms ?? null : null,
    featured: !!v.featured,
    season: v.film_season_id
      ? { id: v.film_season_id, order: v.season_order ?? null }
      : null,
    can_play: released && v.status === "published" && !!v.media_asset_id,
  };
}

/* ---------- live content of any items, in one language with English fallback ---------- */

export async function liveItems(items: any[], locale: string) {
  const picks = items.map((item) => ({
    item,
    p: pickTranslation(item.translations ?? [], locale, "live"),
  }));
  const versions = await versionsByIds(
    picks.map((x) => x.p?.t.live_version_id)
  );
  return picks.flatMap(({ item, p }) =>
    p
      ? [
          {
            item,
            locale: p.locale,
            fallback: p.fallback,
            data: (versions.get(p.t.live_version_id)?.data ?? {}) as any,
          },
        ]
      : []
  );
}

const firstImage = (meta: any): string | null =>
  Array.isArray(meta?.images)
    ? meta.images.find((i: any) => typeof i?.url === "string")?.url ?? null
    : null;

export const personView = (l: { item: any; data: any }) => ({
  id: l.item.id as string,
  name: (l.data.name ?? null) as string | null,
  summary: (l.data.summary ?? null) as string | null,
  image: firstImage(l.item.meta),
});

export async function loadCast(videoId: string, locale: string) {
  const { data: rows, error } = await supabaseAdmin
    .from("film_cast")
    .select("person_id,character_name,billing_order")
    .eq("video_id", videoId)
    .order("billing_order");
  if (error) throw error;
  const ids = (rows ?? []).map((r: any) => r.person_id as string);
  if (!ids.length) return [];

  const items = await inChunks(ids, (c) =>
    supabaseAdmin
      .from("content_items")
      .select(
        "id,type,meta,translations:content_translations(locale,live_version_id)"
      )
      .in("id", c)
  );
  const live = new Map(
    (await liveItems(items, locale)).map((x) => [x.item.id as string, x])
  );
  return (rows ?? []).flatMap((r: any) => {
    const l = live.get(r.person_id);
    return l
      ? [
          {
            ...personView(l),
            character_name: r.character_name as string | null,
            order: r.billing_order as number,
          },
        ]
      : [];
  });
}

/* ---------- scenes ---------- */

export function sceneView(s: any, index: number, locale: string) {
  const titles: any[] = s.titles ?? [];
  const t =
    titles.find((x) => x.locale === locale) ??
    titles.find((x) => x.locale === "en");
  return {
    id: s.id as string,
    number: index + 1,
    start_ms: s.start_ms as number,
    end_ms: s.end_ms as number,
    start: formatTimecode(s.start_ms),
    end: formatTimecode(s.end_ms),
    title: (t?.title ?? null) as string | null,
  };
}

export async function loadScenes(videoId: string, locale: string) {
  const { data, error } = await supabaseAdmin
    .from("scenes")
    .select("id,start_ms,end_ms,titles:scene_translations(locale,title)")
    .eq("video_id", videoId)
    .order("start_ms");
  if (error) throw error;
  return (data ?? []).map((s: any, i: number) => sceneView(s, i, locale));
}

/* ---------- which languages are complete ---------- */

type UiState = Record<
  string,
  { complete: boolean; keys: number; missing: number }
>;

// the interface language is complete when every live English UI string has a live translation
export async function uiCompleteness(): Promise<UiState> {
  const { data, error } = await supabaseAdmin
    .from("content_items")
    .select("id, translations:content_translations(locale,live_version_id)")
    .eq("type", "ui_text");
  if (error) throw error;

  const rows = (data ?? []) as any[];
  const live = (i: any, l: string) =>
    i.translations.some((t: any) => t.locale === l && t.live_version_id);
  const base = rows.filter((i) => live(i, "en"));

  return Object.fromEntries(
    LOCALES.map((l) => {
      const missing = base.filter((i) => !live(i, l)).length;
      return [l, { complete: missing === 0, keys: base.length, missing }];
    })
  );
}

export async function filmCompleteness(film: any, ui: UiState) {
  const released = film.release_status === "released";
  const [tr, subs, scenes, items] = await Promise.all([
    supabaseAdmin
      .from("film_translations")
      .select("locale,title,synopsis")
      .eq("video_id", film.id),
    supabaseAdmin
      .from("subtitle_tracks")
      .select("locale")
      .eq("video_id", film.id)
      .not("published_vtt", "is", null),
    supabaseAdmin
      .from("scenes")
      .select("id, titles:scene_translations(locale)")
      .eq("video_id", film.id),
    supabaseAdmin
      .from("content_items")
      .select("id, translations:content_translations(locale,live_version_id)")
      .eq("video_id", film.id),
  ]);
  for (const r of [tr, subs, scenes, items]) if (r.error) throw r.error;

  const infoOk = new Set(
    (tr.data ?? [])
      .filter((t: any) => t.title?.trim() && t.synopsis?.trim())
      .map((t: any) => t.locale)
  );
  const subsOk = new Set((subs.data ?? []).map((s: any) => s.locale));
  const sceneRows = (scenes.data ?? []) as any[];
  const itemRows = ((items.data ?? []) as any[]).filter((i) =>
    i.translations.some((t: any) => t.locale === "en" && t.live_version_id)
  );

  return LOCALES.map((locale) => {
    const missingScenes = sceneRows.filter(
      (s) => !s.titles.some((t: any) => t.locale === locale)
    ).length;
    const missingContent = itemRows.filter(
      (i) =>
        !i.translations.some(
          (t: any) => t.locale === locale && t.live_version_id
        )
    ).length;

    // an In the Making film has no video, scenes or content yet, so only its info and the interface count
    const parts = {
      info: infoOk.has(locale),
      subtitles: !released || subsOk.has(locale),
      scenes: !released || missingScenes === 0,
      content: !released || missingContent === 0,
      ui: ui[locale]?.complete ?? false,
    };
    return {
      locale,
      complete: Object.values(parts).every(Boolean),
      parts,
      required: {
        info: true,
        subtitles: released,
        scenes: released,
        content: released,
        ui: true,
      },
      missing: {
        scenes: missingScenes,
        content: missingContent,
        ui: ui[locale]?.missing ?? 0,
      },
    };
  });
}
