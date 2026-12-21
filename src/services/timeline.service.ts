import { z } from "zod";
import { supabaseAdmin } from "../config/supabase";
import { pickTranslation, presentItem, versionsByIds } from "./content.service";
import { inChunks } from "./film.service";
import { fetchLines, parseSubtitles } from "./subtitles.service";
import {
  FRAME_MS,
  formatTimecode,
  parseTimeValue,
  snapToGrid,
} from "../utils/time24";

export const anchorSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("time"),
    time: z.union([z.number(), z.string()]),
    duration_ms: z.number().min(1).max(600_000).optional(),
  }),
  z.object({
    type: z.literal("subtitle_line"),
    line_no: z.number().int().min(1),
  }),
  z.object({ type: z.literal("shot"), shot_id: z.string().uuid() }),
  z.object({ type: z.literal("scene"), scene_id: z.string().uuid() }),
]);
// x and y are fractions (0 to 1) of the visible picture area, origin at the top-left
export const hotspotSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
});

export type Anchor = z.infer<typeof anchorSchema>;
export type Layer = "on_screen" | "in_scene";

export const DEFAULT_ON_SCREEN_MS = 5000;
export const MAX_SIMULTANEOUS = 3;
export const round5 = (n: number) => Math.round(n * 100000) / 100000;

export type Resolved = {
  layer: Layer;
  anchor_type: Anchor["type"];
  anchor_scene_id: string | null;
  anchor_shot_id: string | null;
  anchor_line_no: number | null;
  start_ms: number;
  end_ms: number;
};
export type Fail = { ok: false; status: number; message: string };
const fail = (status: number, message: string): Fail => ({
  ok: false,
  status,
  message,
});

async function runtimeOf(videoId: string): Promise<number | null> {
  const { data } = await supabaseAdmin
    .from("videos")
    .select("runtime_ms")
    .eq("id", videoId)
    .maybeSingle();
  return (data?.runtime_ms ?? null) as number | null;
}

/* turns an anchor into the times it covers, on the 24 FPS grid */
export async function resolvePlacement(
  videoId: string,
  anchor: Anchor,
  layer: Layer | undefined,
  snap: boolean
): Promise<{ ok: true; value: Resolved } | Fail> {
  const isScene = anchor.type === "scene";
  const finalLayer: Layer = layer ?? (isScene ? "in_scene" : "on_screen");
  if ((finalLayer === "in_scene") !== isScene)
    return fail(
      400,
      isScene
        ? "A scene anchor belongs to the In This Scene layer"
        : "The In This Scene layer must be anchored to a scene"
    );

  const base = {
    layer: finalLayer,
    anchor_type: anchor.type,
    anchor_scene_id: null,
    anchor_shot_id: null,
    anchor_line_no: null,
  };

  if (anchor.type === "time") {
    const t = parseTimeValue(anchor.time, snap);
    if (!t.ok) return fail(400, t.error);
    const runtime = await runtimeOf(videoId);
    if (runtime && t.ms >= runtime)
      return fail(
        400,
        `That time is after the end of the film (${runtime} ms)`
      );

    let end = snapToGrid(t.ms + (anchor.duration_ms ?? DEFAULT_ON_SCREEN_MS));
    if (runtime) end = Math.min(end, snapToGrid(runtime));
    if (end <= t.ms)
      return fail(400, "That time is too close to the end of the film");
    return { ok: true, value: { ...base, start_ms: t.ms, end_ms: end } };
  }

  if (anchor.type === "subtitle_line") {
    const { data: track } = await supabaseAdmin
      .from("subtitle_tracks")
      .select("id")
      .eq("video_id", videoId)
      .eq("locale", "en")
      .maybeSingle();
    if (!track) return fail(409, "Import the English subtitles first");
    const { data: line } = await supabaseAdmin
      .from("subtitle_lines")
      .select("start_ms,end_ms")
      .eq("track_id", track.id)
      .eq("line_no", anchor.line_no)
      .maybeSingle();
    if (!line || line.start_ms == null)
      return fail(
        400,
        `English subtitle line ${anchor.line_no} does not exist`
      );
    return {
      ok: true,
      value: {
        ...base,
        anchor_line_no: anchor.line_no,
        start_ms: line.start_ms,
        end_ms: line.end_ms,
      },
    };
  }

  if (anchor.type === "shot") {
    const { data: shot } = await supabaseAdmin
      .from("shots")
      .select("start_ms,end_ms")
      .eq("id", anchor.shot_id)
      .eq("video_id", videoId)
      .maybeSingle();
    if (!shot) return fail(400, "That shot does not belong to this film");
    return {
      ok: true,
      value: {
        ...base,
        anchor_shot_id: anchor.shot_id,
        start_ms: shot.start_ms,
        end_ms: shot.end_ms,
      },
    };
  }

  const { data: scene } = await supabaseAdmin
    .from("scenes")
    .select("start_ms,end_ms")
    .eq("id", anchor.scene_id)
    .eq("video_id", videoId)
    .maybeSingle();
  if (!scene) return fail(400, "That scene does not belong to this film");
  return {
    ok: true,
    value: {
      ...base,
      anchor_scene_id: anchor.scene_id,
      start_ms: scene.start_ms,
      end_ms: scene.end_ms,
    },
  };
}

/* a stored row (placement or suggestion) back into an anchor */
export function anchorOfRow(r: any): Anchor {
  if (r.anchor_type === "subtitle_line")
    return { type: "subtitle_line", line_no: r.anchor_line_no };
  if (r.anchor_type === "shot")
    return { type: "shot", shot_id: r.anchor_shot_id };
  if (r.anchor_type === "scene")
    return { type: "scene", scene_id: r.anchor_scene_id };
  return { type: "time", time: r.start_ms, duration_ms: r.end_ms - r.start_ms };
}

/* after a scene, shot or English subtitle changes, placements anchored to it follow it */
export async function refreshResolved(videoId: string) {
  const { data: rows, error } = await supabaseAdmin
    .from("placements")
    .select("*")
    .eq("video_id", videoId)
    .neq("anchor_type", "time");
  if (error) throw error;
  if (!rows?.length) return { checked: 0, updated: 0, broken: 0 };

  const [scenes, shots, track] = await Promise.all([
    supabaseAdmin
      .from("scenes")
      .select("id,start_ms,end_ms")
      .eq("video_id", videoId),
    supabaseAdmin
      .from("shots")
      .select("id,start_ms,end_ms")
      .eq("video_id", videoId),
    supabaseAdmin
      .from("subtitle_tracks")
      .select("id")
      .eq("video_id", videoId)
      .eq("locale", "en")
      .maybeSingle(),
  ]);
  const sceneMap = new Map((scenes.data ?? []).map((s: any) => [s.id, s]));
  const shotMap = new Map((shots.data ?? []).map((s: any) => [s.id, s]));
  const lineMap = new Map(
    (track.data ? await fetchLines(track.data.id) : []).map((l: any) => [
      l.line_no,
      l,
    ])
  );

  let updated = 0;
  let broken = 0;
  for (const r of rows) {
    const target: any =
      r.anchor_type === "scene"
        ? sceneMap.get(r.anchor_scene_id)
        : r.anchor_type === "shot"
        ? shotMap.get(r.anchor_shot_id)
        : lineMap.get(r.anchor_line_no);

    if (!target || target.start_ms == null) {
      broken++;
      if (!r.broken)
        await supabaseAdmin
          .from("placements")
          .update({
            broken: true,
            broken_reason: `The ${r.anchor_type.replace(
              "_",
              " "
            )} it was anchored to no longer exists`,
          })
          .eq("id", r.id);
      continue;
    }
    if (
      target.start_ms !== r.start_ms ||
      target.end_ms !== r.end_ms ||
      r.broken
    ) {
      updated++;
      await supabaseAdmin
        .from("placements")
        .update({
          start_ms: target.start_ms,
          end_ms: target.end_ms,
          broken: false,
          broken_reason: null,
        })
        .eq("id", r.id);
    }
  }
  return { checked: rows.length, updated, broken };
}

/* ---------- the timeline payload (the contract for every client) ---------- */

export async function buildTimeline(
  film: { id: string; slug: string; runtime_ms: number | null },
  locale: string,
  source: "live" | "working"
) {
  const [scenesRes, shotsRes, placementsRes, tracksRes] = await Promise.all([
    supabaseAdmin
      .from("scenes")
      .select("id,start_ms,end_ms,titles:scene_translations(locale,title)")
      .eq("video_id", film.id)
      .order("start_ms"),
    supabaseAdmin
      .from("shots")
      .select("id,start_ms,end_ms")
      .eq("video_id", film.id)
      .order("start_ms"),
    supabaseAdmin
      .from("placements")
      .select("*")
      .eq("video_id", film.id)
      .order("start_ms"),
    supabaseAdmin
      .from("subtitle_tracks")
      .select("id,locale,published_vtt")
      .eq("video_id", film.id),
  ]);
  for (const r of [scenesRes, shotsRes, placementsRes, tracksRes])
    if (r.error) throw r.error;

  const scenes = (scenesRes.data ?? []).map((s: any) => {
    const t =
      s.titles.find((x: any) => x.locale === locale) ??
      s.titles.find((x: any) => x.locale === "en");
    return {
      id: s.id as string,
      start_ms: s.start_ms as number,
      end_ms: s.end_ms as number,
      title: (t?.title ?? null) as string | null,
    };
  });
  const shots = (shotsRes.data ?? []).map((s: any) => ({
    id: s.id as string,
    start_ms: s.start_ms as number,
    end_ms: s.end_ms as number,
  }));

  /* subtitles: the published file (live) or the working lines (preview) */
  const tracks = (tracksRes.data ?? []) as any[];
  const byLocale = new Map(tracks.map((t) => [t.locale, t]));
  let cues: {
    id: string;
    line_no: number;
    start_ms: number;
    end_ms: number;
    text: string;
  }[] = [];
  let cuesLocale: string | null = null;

  if (source === "live") {
    const t = byLocale.get(locale)?.published_vtt
      ? byLocale.get(locale)
      : byLocale.get("en")?.published_vtt
      ? byLocale.get("en")
      : null;
    if (t) {
      cuesLocale = t.locale;
      cues = parseSubtitles(t.published_vtt).cues.map((c, i) => ({
        id: `c${i + 1}`,
        line_no: i + 1,
        ...c,
      }));
    }
  } else if (byLocale.get("en")) {
    const english = await fetchLines(byLocale.get("en").id);
    const texts = new Map<number, string>();
    cuesLocale = "en";
    if (locale !== "en" && byLocale.get(locale)) {
      (await fetchLines(byLocale.get(locale).id)).forEach((l: any) =>
        texts.set(l.line_no, l.text)
      );
      cuesLocale = locale;
    }
    cues = english.map((l: any) => ({
      id: `c${l.line_no}`,
      line_no: l.line_no,
      start_ms: l.start_ms,
      end_ms: l.end_ms,
      text: texts.get(l.line_no) ?? l.text,
    }));
  }

  /* cards and their placements */
  const placements = (placementsRes.data ?? []) as any[];
  const cardIds = [...new Set(placements.map((p) => p.card_id as string))];
  const items = await inChunks(cardIds, (c) =>
    supabaseAdmin
      .from("content_items")
      .select(
        "*, card:cards(*), translations:content_translations(locale,status,current_version_id,live_version_id)"
      )
      .in("id", c)
  );
  const picks = items.map((item) => ({
    item,
    p: pickTranslation(item.translations ?? [], locale, source),
  }));
  const versions = await versionsByIds(
    picks.map((x) => (x.p ? x.p.t[x.p.field] : null))
  );
  const links = await inChunks(cardIds, (c) =>
    supabaseAdmin
      .from("content_links")
      .select("from_id,to_id,kind")
      .in("from_id", c)
  );

  const cards: Record<string, unknown> = {};
  for (const { item, p } of picks) {
    if (!p) continue;
    const data: any = versions.get(p.t[p.field])?.data;
    if (!data) continue;
    const view = presentItem(item);
    cards[item.id] = {
      kind: view.card?.kind ?? null,
      title: data.title ?? null,
      subtitle: data.subtitle ?? null,
      overview: data.overview ?? [],
      on_screen: data.on_screen ?? null,
      facts: data.facts ?? [],
      questions: data.questions ?? [],
      sources: data.sources ?? [],
      images: view.images,
      picture: view.card?.picture ?? null,
      links: links
        .filter((l: any) => l.from_id === item.id)
        .map((l: any) => ({ to_id: l.to_id, kind: l.kind })),
      locale: p.locale,
      fallback: p.fallback,
    };
  }

  const out = placements
    .filter((p) => cards[p.card_id] && (source === "working" || !p.broken))
    .map((p) => ({
      id: p.id as string,
      card: p.card_id as string,
      layer: p.layer as Layer,
      start_ms: p.start_ms as number,
      end_ms: p.end_ms as number,
      hotspot:
        p.hotspot_x == null
          ? null
          : { x: Number(p.hotspot_x), y: Number(p.hotspot_y) },
      ...(source === "working"
        ? { anchor: anchorOfRow(p), broken: p.broken }
        : {}),
    }));

  return {
    schema: 1,
    film: film.slug,
    version: null as number | null, // set by the release builder in Phase 10
    source,
    locale,
    subtitle_locale: cuesLocale,
    fps: 24,
    duration_ms: film.runtime_ms,
    generated_at: new Date().toISOString(),
    scenes,
    shots,
    cues,
    placements: out,
    cards,
  };
}

/* ---------- validation (feeds the release gate in Phases 9 and 10) ---------- */

export type Issue = {
  severity: "error" | "warning";
  code: string;
  message: string;
  subject?: Record<string, unknown>;
};

export async function validateTimeline(film: {
  id: string;
  runtime_ms: number | null;
}) {
  const issues: Issue[] = [];
  const error = (
    code: string,
    message: string,
    subject?: Record<string, unknown>
  ) => issues.push({ severity: "error", code, message, subject });
  const warning = (
    code: string,
    message: string,
    subject?: Record<string, unknown>
  ) => issues.push({ severity: "warning", code, message, subject });

  const runtime = film.runtime_ms;
  const frame = Math.ceil(FRAME_MS);
  const limit = runtime ? runtime + frame : null;

  const [sc, sh, pl, tr, cardsRes] = await Promise.all([
    supabaseAdmin
      .from("scenes")
      .select("id,start_ms,end_ms,titles:scene_translations(locale)")
      .eq("video_id", film.id),
    supabaseAdmin
      .from("shots")
      .select("id,start_ms,end_ms")
      .eq("video_id", film.id),
    supabaseAdmin.from("placements").select("*").eq("video_id", film.id),
    supabaseAdmin
      .from("subtitle_tracks")
      .select("id,locale")
      .eq("video_id", film.id),
    supabaseAdmin
      .from("content_items")
      .select("id, translations:content_translations(locale,live_version_id)")
      .eq("video_id", film.id)
      .eq("type", "card"),
  ]);
  for (const r of [sc, sh, pl, tr, cardsRes]) if (r.error) throw r.error;

  const scenes = ((sc.data ?? []) as any[]).sort(
    (a, b) => a.start_ms - b.start_ms
  );
  const shots = ((sh.data ?? []) as any[]).sort(
    (a, b) => a.start_ms - b.start_ms
  );
  const placements = (pl.data ?? []) as any[];
  const cards = (cardsRes.data ?? []) as any[];
  const en = (tr.data ?? []).find((t: any) => t.locale === "en");
  const cues = en ? await fetchLines(en.id) : [];

  /* scenes */
  if (!scenes.length) warning("no_scenes", "The film has no scenes yet");
  let gap = 0;
  let untitled = 0;
  scenes.forEach((s, i) => {
    const prevEnd = i === 0 ? 0 : scenes[i - 1].end_ms;
    if (i > 0 && s.start_ms < prevEnd)
      error(
        "scene_overlap",
        `Scenes overlap at ${formatTimecode(s.start_ms)}`,
        { scene_ids: [scenes[i - 1].id, s.id] }
      );
    else if (s.start_ms - prevEnd > frame) gap += s.start_ms - prevEnd;
    if (limit !== null && s.end_ms > limit)
      error(
        "scene_after_end",
        `A scene ends after the end of the film (${formatTimecode(s.end_ms)})`,
        { scene_id: s.id }
      );
    if (!s.titles.some((t: any) => t.locale === "en")) untitled++;
  });
  if (
    scenes.length &&
    runtime &&
    runtime - scenes[scenes.length - 1].end_ms > 1000
  )
    gap += runtime - scenes[scenes.length - 1].end_ms;
  if (gap > 0)
    warning(
      "scene_gaps",
      `${(gap / 1000).toFixed(1)} s of the film is not inside any scene`
    );
  if (untitled)
    warning("scene_untitled", `${untitled} scene(s) have no English title`);

  /* shots */
  if (!shots.length) warning("no_shots", "The film has no shots yet");
  shots.forEach((s, i) => {
    if (i > 0 && s.start_ms < shots[i - 1].end_ms)
      error("shot_overlap", `Shots overlap at ${formatTimecode(s.start_ms)}`, {
        shot_ids: [shots[i - 1].id, s.id],
      });
    if (limit !== null && s.end_ms > limit)
      error(
        "shot_after_end",
        `A shot ends after the end of the film (${formatTimecode(s.end_ms)})`,
        { shot_id: s.id }
      );
  });

  /* subtitles */
  if (!cues.length)
    warning("no_subtitles", "There are no English subtitles yet");
  const lateCues =
    limit === null
      ? 0
      : cues.filter((c: any) => c.end_ms > limit + 1000).length;
  if (lateCues)
    warning(
      "cues_after_end",
      `${lateCues} subtitle line(s) end after the end of the film`
    );
  const overlapCues = cues.filter(
    (c: any, i: number) => i > 0 && c.start_ms < cues[i - 1].end_ms
  ).length;
  if (overlapCues)
    warning(
      "cues_overlap",
      `${overlapCues} subtitle line(s) overlap the previous one`
    );

  /* placements */
  const liveEnglish = new Set(
    cards
      .filter((c) =>
        c.translations.some((t: any) => t.locale === "en" && t.live_version_id)
      )
      .map((c) => c.id as string)
  );
  const placed = new Set<string>();
  const seen = new Set<string>();
  let noHotspot = 0;
  let hidden = 0;
  for (const p of placements) {
    placed.add(p.card_id);
    if (p.broken)
      error(
        "placement_broken",
        `A placement is anchored to something that no longer exists`,
        { placement_id: p.id }
      );
    if (limit !== null && p.end_ms > limit)
      error(
        "placement_after_end",
        `A placement ends after the end of the film (${formatTimecode(
          p.end_ms
        )})`,
        { placement_id: p.id }
      );
    const key = `${p.card_id}|${p.layer}|${p.start_ms}|${p.end_ms}`;
    if (seen.has(key))
      warning(
        "placement_duplicate",
        `The same card is placed twice at ${formatTimecode(p.start_ms)}`,
        { placement_id: p.id }
      );
    seen.add(key);
    if (p.layer === "on_screen" && p.hotspot_x == null) noHotspot++;
    if (!liveEnglish.has(p.card_id)) hidden++;
  }
  if (noHotspot)
    warning(
      "no_hotspot",
      `${noHotspot} On Screen placement(s) have no hotspot, so they show in the panel only`
    );
  if (hidden)
    warning(
      "card_not_live",
      `${hidden} placement(s) point to cards that are not live in English, so viewers will not see them`
    );

  const unplaced = [...liveEnglish].filter((id) => !placed.has(id));
  if (unplaced.length)
    warning(
      "cards_unplaced",
      `${unplaced.length} live card(s) have no placement`,
      { card_ids: unplaced.slice(0, 50) }
    );

  const onScreen = placements.filter(
    (p) => p.layer === "on_screen" && !p.broken
  );
  const events: [number, number][] = onScreen.flatMap(
    (p) =>
      [
        [p.start_ms, 1],
        [p.end_ms, -1],
      ] as [number, number][]
  );
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]); // an end comes before a start at the same moment
  let current = 0;
  let max = 0;
  let at = 0;
  for (const [t, d] of events) {
    current += d;
    if (current > max) {
      max = current;
      at = t;
    }
  }
  if (max > MAX_SIMULTANEOUS)
    warning(
      "too_many_on_screen",
      `${max} On Screen cards overlap at ${formatTimecode(
        at
      )} (the recommended limit is ${MAX_SIMULTANEOUS})`
    );

  const errors = issues.filter((i) => i.severity === "error").length;
  return {
    ok: errors === 0,
    errors,
    warnings: issues.length - errors,
    issues,
    stats: {
      scenes: scenes.length,
      shots: shots.length,
      cues: cues.length,
      placements: placements.length,
      cards_placed: placed.size,
      cards_unplaced: unplaced.length,
    },
  };
}
