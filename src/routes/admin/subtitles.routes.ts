import { Router, Response } from "express";
import { z } from "zod";
import { supabaseAdmin } from "../../config/supabase";
import { AuthRequest, requirePermission } from "../../middleware/auth";
import { uuidParam } from "../../middleware/validate";
import { can, Permission } from "../../services/permissions";
import { audit } from "../../services/audit";
import { LOCALES } from "../../services/content.service";
import { frameToMs, msToFrame, snapToGrid } from "../../utils/time24";
import { refreshResolved } from "../../services/timeline.service";
import {
  LOCALE_LABELS,
  SOURCE_LOCALE,
  Cue,
  blockersOf,
  derivedStatus,
  fetchLines,
  mergeLines,
  msToClock,
  parseSubtitles,
  statsOf,
  toVtt,
} from "../../services/subtitles.service";

const router = Router();
router.param("videoId", uuidParam);
router.param("locale", (_req, res, next, value) =>
  (LOCALES as readonly string[]).includes(value)
    ? next()
    : res
        .status(400)
        .json({ message: `locale must be one of: ${LOCALES.join(", ")}` })
);
router.param("n", (_req, res, next, value) =>
  /^\d{1,5}$/.test(value) && Number(value) >= 1
    ? next()
    : res.status(400).json({ message: "Invalid line number" })
);

const LOCKED_MESSAGE =
  "English subtitles are locked. A Tech user can replace them by importing a corrected file.";

/* ---------- helpers ---------- */

async function loadFilm(id: string) {
  const { data, error } = await supabaseAdmin
    .from("videos")
    .select("id,title,media_asset_id")
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function loadTrack(videoId: string, locale: string) {
  const { data, error } = await supabaseAdmin
    .from("subtitle_tracks")
    .select("*")
    .eq("video_id", videoId)
    .eq("locale", locale)
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function englishLines(videoId: string) {
  const t = await loadTrack(videoId, SOURCE_LOCALE);
  return t ? fetchLines(t.id) : [];
}

const trackSummary = (t: any) => ({
  locale: t.locale,
  label: LOCALE_LABELS[t.locale] ?? t.locale,
  exists: true,
  locked: t.locked,
  status: derivedStatus(t),
  has_unpublished_changes: !!t.published_vtt && t.dirty,
  source_version: t.source_version,
  published_at: t.published_at,
});

const permissionFor = (locale: string): Permission =>
  locale === SOURCE_LOCALE ? "subtitle:edit_source" : "subtitle:translate";

function rpcFail(res: Response, error: { code?: string; message: string }) {
  const status = (
    { P0404: 404, P0409: 409, P0423: 423, "23514": 400 } as Record<
      string,
      number
    >
  )[error.code ?? ""];
  if (!status) {
    console.error("RPC failed:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
  return res.status(status).json({ message: error.message });
}

/* ---------- overview: one row per language ---------- */

router.get("/videos/:videoId/subtitles", async (req, res) => {
  const film = await loadFilm(req.params.videoId);
  if (!film) return res.status(404).json({ message: "Film not found" });

  const { data, error } = await supabaseAdmin
    .from("subtitle_tracks")
    .select("*")
    .eq("video_id", film.id);
  if (error) throw error;
  const byLocale = new Map((data ?? []).map((t: any) => [t.locale, t]));

  const english = byLocale.get(SOURCE_LOCALE)
    ? await fetchLines(byLocale.get(SOURCE_LOCALE).id)
    : [];
  const tracks: Record<string, unknown>[] = [];

  for (const locale of LOCALES) {
    const t = byLocale.get(locale);
    if (!t) {
      tracks.push({
        locale,
        label: LOCALE_LABELS[locale] ?? locale,
        exists: false,
      });
      continue;
    }
    if (locale === SOURCE_LOCALE) {
      tracks.push({
        ...trackSummary(t),
        line_count: english.length,
        can_publish: english.length > 0,
        blockers: english.length
          ? []
          : ["No lines yet. Import an SRT or VTT file"],
      });
      continue;
    }
    const lines = await fetchLines(t.id);
    const stats = statsOf(
      mergeLines(english, lines),
      lines.length,
      english.length
    );
    const blockers = english.length
      ? blockersOf(stats)
      : ["English subtitles are not imported yet"];
    tracks.push({
      ...trackSummary(t),
      stats,
      can_publish: blockers.length === 0,
      blockers,
    });
  }

  res.json({
    film: { id: film.id, title: film.title },
    source_locale: SOURCE_LOCALE,
    tracks,
  });
});

/* ---------- the line list ---------- */

router.get("/videos/:videoId/subtitles/:locale/lines", async (req, res) => {
  const q = z
    .object({
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(1000).default(200),
      filter: z.enum(["missing", "needs_review", "stale", "ok"]).optional(),
    })
    .safeParse(req.query);
  if (!q.success) return res.status(400).json(q.error.flatten());

  const film = await loadFilm(req.params.videoId);
  if (!film) return res.status(404).json({ message: "Film not found" });
  const { page, limit, filter } = q.data;
  const locale = req.params.locale;

  const track = await loadTrack(film.id, locale);
  const lines = track ? await fetchLines(track.id) : [];

  if (locale === SOURCE_LOCALE) {
    const items = lines.map((l) => ({
      line_no: l.line_no,
      start_ms: l.start_ms,
      end_ms: l.end_ms,
      start: msToClock(l.start_ms),
      end: msToClock(l.end_ms),
      text: l.text,
    }));
    return res.json({
      locale,
      locked: track?.locked ?? false,
      exists: !!track,
      total: items.length,
      page,
      limit,
      items: items.slice((page - 1) * limit, page * limit),
    });
  }

  const english = await englishLines(film.id);
  if (!english.length)
    return res
      .status(409)
      .json({ message: "Import the English subtitles first" });

  const merged = mergeLines(english, lines);
  const stats = statsOf(merged, lines.length, english.length);
  const shown = filter ? merged.filter((m) => m.status === filter) : merged;

  res.json({
    locale,
    locked: false,
    exists: !!track,
    stats,
    total: shown.length,
    page,
    limit,
    items: shown.slice((page - 1) * limit, page * limit),
  });
});

/* ---------- English: import (this is also how a locked track is replaced) ---------- */

router.post(
  "/videos/:videoId/subtitles/en/import",
  requirePermission("subtitle:edit_source"),
  async (req: AuthRequest, res) => {
    const body = z
      .object({
        content: z.string().min(1).max(900_000),
        reason: z.string().max(500).optional(),
      })
      .safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());

    const film = await loadFilm(req.params.videoId);
    if (!film) return res.status(404).json({ message: "Film not found" });

    const parsed = parseSubtitles(body.data.content);
    if (parsed.errors.length)
      return res.status(400).json({
        message: "The subtitle file has problems",
        errors: parsed.errors.slice(0, 50),
      });

    const warnings = [...parsed.warnings];
    if (film.media_asset_id) {
      const { data: media } = await supabaseAdmin
        .from("media_assets")
        .select("duration_seconds")
        .eq("id", film.media_asset_id)
        .maybeSingle();
      const last = parsed.cues[parsed.cues.length - 1].end_ms / 1000;
      if (media?.duration_seconds && last > Number(media.duration_seconds) + 2)
        warnings.push(
          `The last cue ends at ${Math.round(
            last
          )}s, after the end of the film (${Math.round(
            Number(media.duration_seconds)
          )}s)`
        );
    }

    // every subtitle time sits on the 24 FPS frame grid
    let snapped = 0;
    const cues = parsed.cues.map((c) => {
      const start = snapToGrid(c.start_ms);
      const end = Math.max(
        snapToGrid(c.end_ms),
        frameToMs(msToFrame(start) + 1)
      );
      if (start !== c.start_ms || end !== c.end_ms) snapped++;
      return { ...c, start_ms: start, end_ms: end };
    });

    const existing = await loadTrack(film.id, SOURCE_LOCALE);
    const { data, error } = await supabaseAdmin.rpc("subtitle_import_source", {
      p_video_id: film.id,
      p_locale: SOURCE_LOCALE,
      p_lines: cues,
      p_reason: body.data.reason ?? null,
      p_actor_id: req.user!.id,
      p_actor_email: req.user!.email ?? null,
      p_actor_roles: req.user!.roles,
    });
    if (error) return rpcFail(res, error);
    res.locals.audited = true;

    // translations are now measured against the new English
    await supabaseAdmin
      .from("subtitle_tracks")
      .update({ dirty: true })
      .eq("video_id", film.id)
      .neq("locale", SOURCE_LOCALE);
    const placements = await refreshResolved(film.id);
    const track = Array.isArray(data) ? data[0] : data;
    res.status(existing && existing.source_version > 0 ? 200 : 201).json({
      track: trackSummary(track),
      cues: cues.length,
      snapped, // <- add
      replaced: !!existing && existing.source_version > 0,
      warnings,
      placements, // <- add
    });
  }
);

/* ---------- translations: line by line ---------- */

async function saveLines(
  req: AuthRequest,
  res: Response,
  entries: { line_no: number; text: string }[]
) {
  const locale = req.params.locale;
  if (locale === SOURCE_LOCALE)
    return res.status(423).json({ message: LOCKED_MESSAGE });

  const film = await loadFilm(req.params.videoId);
  if (!film) return res.status(404).json({ message: "Film not found" });

  const english = await englishLines(film.id);
  if (!english.length)
    return res
      .status(409)
      .json({ message: "Import the English subtitles first" });

  const en = new Map(english.map((l) => [l.line_no, l]));
  const unique = [...new Map(entries.map((e) => [e.line_no, e])).values()]; // last value wins
  const bad = unique.filter((e) => !en.has(e.line_no)).map((e) => e.line_no);
  if (bad.length)
    return res.status(400).json({
      message: "These lines do not exist in the English subtitles",
      line_nos: bad,
    });

  const me = req.user!.id;
  const made = await supabaseAdmin
    .from("subtitle_tracks")
    .upsert(
      { video_id: film.id, locale, created_by: me },
      { onConflict: "video_id,locale", ignoreDuplicates: true }
    );
  if (made.error) throw made.error;

  const track = await loadTrack(film.id, locale);
  if (!track) return res.status(500).json({ message: "Internal server error" });

  const { error } = await supabaseAdmin.from("subtitle_lines").upsert(
    unique.map((e) => ({
      track_id: track.id,
      line_no: e.line_no,
      text: e.text,
      origin: "human",
      reviewed: true,
      reviewed_by: me,
      source_text: en.get(e.line_no).text, // what this line was written against
      updated_by: me,
    })),
    { onConflict: "track_id,line_no" }
  );
  if (error) return res.status(400).json({ message: error.message });

  await supabaseAdmin
    .from("subtitle_tracks")
    .update({ dirty: true })
    .eq("id", track.id);
  res.json({ saved: unique.length });
}

const textField = z
  .string()
  .trim()
  .min(1, "Use DELETE to clear a line")
  .max(1000);

// several lines at once
router.put(
  "/videos/:videoId/subtitles/:locale/lines",
  requirePermission("subtitle:translate"),
  async (req: AuthRequest, res) => {
    const body = z
      .object({
        lines: z
          .array(
            z.object({ line_no: z.number().int().min(1), text: textField })
          )
          .min(1)
          .max(500),
      })
      .safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    return saveLines(req, res, body.data.lines);
  }
);

// one line
router.put(
  "/videos/:videoId/subtitles/:locale/lines/:n",
  requirePermission("subtitle:translate"),
  async (req: AuthRequest, res) => {
    const body = z.object({ text: textField }).safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    return saveLines(req, res, [
      { line_no: Number(req.params.n), text: body.data.text },
    ]);
  }
);

router.delete(
  "/videos/:videoId/subtitles/:locale/lines/:n",
  requirePermission("subtitle:translate"),
  async (req: AuthRequest, res) => {
    if (req.params.locale === SOURCE_LOCALE)
      return res.status(423).json({ message: LOCKED_MESSAGE });
    const track = await loadTrack(req.params.videoId, req.params.locale);
    if (!track)
      return res
        .status(404)
        .json({ message: "No subtitles for this language yet" });

    const { error } = await supabaseAdmin
      .from("subtitle_lines")
      .delete()
      .eq("track_id", track.id)
      .eq("line_no", Number(req.params.n));
    if (error) return res.status(400).json({ message: error.message });
    await supabaseAdmin
      .from("subtitle_tracks")
      .update({ dirty: true })
      .eq("id", track.id);
    res.status(204).send();
  }
);

// a person confirms machine lines or stale lines as correct, without changing the text
router.post(
  "/videos/:videoId/subtitles/:locale/confirm",
  requirePermission("subtitle:translate"),
  async (req: AuthRequest, res) => {
    const body = z
      .object({
        line_nos: z.array(z.number().int().min(1)).min(1).max(1000).optional(),
        all: z.boolean().optional(),
      })
      .refine((b) => !!b.line_nos !== !!b.all, {
        message: "Send either line_nos or all: true",
      })
      .safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    if (req.params.locale === SOURCE_LOCALE)
      return res.status(423).json({ message: LOCKED_MESSAGE });

    const track = await loadTrack(req.params.videoId, req.params.locale);
    if (!track)
      return res
        .status(404)
        .json({ message: "No subtitles for this language yet" });

    const english = await englishLines(req.params.videoId);
    const merged = mergeLines(english, await fetchLines(track.id));
    const wanted = new Set(body.data.line_nos ?? []);
    const targets = merged.filter(
      (m) =>
        (m.status === "needs_review" || m.status === "stale") &&
        (body.data.all || wanted.has(m.line_no))
    );
    if (!targets.length) return res.json({ confirmed: 0 });

    const me = req.user!.id;
    const { error } = await supabaseAdmin.from("subtitle_lines").upsert(
      targets.map((m) => ({
        track_id: track.id,
        line_no: m.line_no,
        text: m.text as string,
        source_text: m.source_text, // accepted as still correct against the current English
        reviewed: true,
        reviewed_by: me,
        updated_by: me,
      })),
      { onConflict: "track_id,line_no" }
    );
    if (error) return res.status(400).json({ message: error.message });
    await supabaseAdmin
      .from("subtitle_tracks")
      .update({ dirty: true })
      .eq("id", track.id);
    res.json({ confirmed: targets.length });
  }
);

/* ---------- publishing (film content, so no review stages) ---------- */

router.post(
  "/videos/:videoId/subtitles/:locale/publish",
  async (req: AuthRequest, res) => {
    const locale = req.params.locale;
    const need = permissionFor(locale);
    if (!can(req.user!.roles, need))
      return res.status(403).json({ message: `Requires ${need}` });

    const film = await loadFilm(req.params.videoId);
    if (!film) return res.status(404).json({ message: "Film not found" });
    const track = await loadTrack(film.id, locale);
    if (!track)
      return res
        .status(404)
        .json({ message: "No subtitles for this language yet" });

    const english = await englishLines(film.id);
    let cues: Cue[];
    let blockers: string[] = [];

    if (locale === SOURCE_LOCALE) {
      cues = english.map((l) => ({
        start_ms: l.start_ms,
        end_ms: l.end_ms,
        text: l.text,
      }));
      if (!cues.length) blockers = ["No lines yet. Import an SRT or VTT file"];
    } else {
      const lines = await fetchLines(track.id);
      const merged = mergeLines(english, lines);
      blockers = english.length
        ? blockersOf(statsOf(merged, lines.length, english.length))
        : ["English subtitles are not imported yet"];
      cues = merged
        .filter((m) => m.text !== null)
        .map((m) => ({
          start_ms: m.start_ms,
          end_ms: m.end_ms,
          text: m.text as string,
        }));
    }
    if (blockers.length)
      return res
        .status(409)
        .json({ message: "Not ready to publish", blockers });

    const vtt = toVtt(cues);
    const { error } = await supabaseAdmin
      .from("subtitle_tracks")
      .update({
        published_vtt: vtt,
        published_at: new Date().toISOString(),
        published_by: req.user!.id,
        dirty: false,
      })
      .eq("id", track.id);
    if (error) return res.status(400).json({ message: error.message });

    await audit(req, {
      action: "subtitles.publish",
      entityType: "subtitle_track",
      entityId: track.id,
      filmId: film.id,
      summary: `Published ${locale} subtitles (${cues.length} lines)`,
      before: { published_at: track.published_at },
      after: { lines: cues.length, bytes: vtt.length },
    });
    res.json({ locale, status: "published", lines: cues.length });
  }
);

router.post(
  "/videos/:videoId/subtitles/:locale/unpublish",
  async (req: AuthRequest, res) => {
    const locale = req.params.locale;
    const need = permissionFor(locale);
    if (!can(req.user!.roles, need))
      return res.status(403).json({ message: `Requires ${need}` });

    const track = await loadTrack(req.params.videoId, locale);
    if (!track || !track.published_vtt)
      return res
        .status(409)
        .json({ message: "These subtitles are not published" });

    const { error } = await supabaseAdmin
      .from("subtitle_tracks")
      .update({ published_vtt: null, published_at: null, dirty: true })
      .eq("id", track.id);
    if (error) return res.status(400).json({ message: error.message });

    await audit(req, {
      action: "subtitles.unpublish",
      entityType: "subtitle_track",
      entityId: track.id,
      filmId: track.video_id,
      summary: `Unpublished ${locale} subtitles`,
      before: { published_at: track.published_at },
    });
    res.json({ locale, status: "draft" });
  }
);

/* ---------- preview: load any language into the player ---------- */

router.get("/videos/:videoId/subtitles/:locale/vtt", async (req, res) => {
  const q = z
    .enum(["working", "published"])
    .default("working")
    .safeParse(req.query.source);
  if (!q.success)
    return res
      .status(400)
      .json({ message: "source must be working or published" });

  const track = await loadTrack(req.params.videoId, req.params.locale);
  if (!track)
    return res
      .status(404)
      .json({ message: "No subtitles for this language yet" });

  let vtt: string;
  if (q.data === "published") {
    if (!track.published_vtt)
      return res
        .status(404)
        .json({ message: "These subtitles are not published" });
    vtt = track.published_vtt;
  } else if (req.params.locale === SOURCE_LOCALE) {
    vtt = toVtt(
      (await fetchLines(track.id)).map((l) => ({
        start_ms: l.start_ms,
        end_ms: l.end_ms,
        text: l.text,
      }))
    );
  } else {
    const merged = mergeLines(
      await englishLines(track.video_id),
      await fetchLines(track.id)
    );
    vtt = toVtt(
      merged
        .filter((m) => m.text !== null)
        .map((m) => ({
          start_ms: m.start_ms,
          end_ms: m.end_ms,
          text: m.text as string,
        }))
    );
  }
  res.set("Content-Type", "text/vtt; charset=utf-8").send(vtt);
});

export default router;
