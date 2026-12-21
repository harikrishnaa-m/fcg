import { Router, Response } from "express";
import { z } from "zod";
import { supabaseAdmin } from "../../config/supabase";
import { AuthRequest, requirePermission } from "../../middleware/auth";
import { uuidParam } from "../../middleware/validate";
import { audit } from "../../services/audit";
import {
  LOCALES,
  titleOf,
  translationState,
  versionsByIds,
} from "../../services/content.service";
import {
  anchorOfRow,
  anchorSchema,
  buildTimeline,
  hotspotSchema,
  refreshResolved,
  resolvePlacement,
  round5,
  validateTimeline,
} from "../../services/timeline.service";
import { formatTimecode, timeInput } from "../../utils/time24";

const router = Router();
router.param("id", uuidParam);
router.param("videoId", uuidParam);

const uuid = z.string().uuid();
const layerEnum = z.enum(["on_screen", "in_scene"]);

async function filmOf(id: string) {
  const { data, error } = await supabaseAdmin
    .from("videos")
    .select("id,slug,title,runtime_ms,media_asset_id")
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  return data;
}

function dbFail(res: Response, e: { code?: string; message: string }) {
  if (e.code === "23503")
    return res
      .status(409)
      .json({
        message: "Placements still use this item. Move or delete them first.",
      });
  if (e.code === "P0404") return res.status(404).json({ message: e.message });
  if (e.code === "P0409") return res.status(409).json({ message: e.message });
  if (e.code === "23514")
    return res
      .status(400)
      .json({ message: "A time or position is outside the allowed range" });
  console.error(e);
  return res.status(400).json({ message: e.message });
}

const first = (d: any) => (Array.isArray(d) ? d[0] : d);

/* ---------- views ---------- */

const hotspotOf = (r: any) =>
  r.hotspot_x == null
    ? null
    : { x: Number(r.hotspot_x), y: Number(r.hotspot_y) };

const placementView = (p: any) => ({
  id: p.id as string,
  card_id: p.card_id as string,
  layer: p.layer as string,
  anchor: anchorOfRow(p),
  start_ms: p.start_ms as number,
  end_ms: p.end_ms as number,
  start: formatTimecode(p.start_ms),
  end: formatTimecode(p.end_ms),
  hotspot: hotspotOf(p),
  broken: !!p.broken,
  broken_reason: (p.broken_reason ?? null) as string | null,
  source: p.source as string,
});

const suggestionView = (s: any) => ({
  id: s.id as string,
  card_id: s.card_id as string,
  layer: s.layer as string,
  anchor: anchorOfRow(s),
  start_ms: s.start_ms as number,
  end_ms: s.end_ms as number,
  start: formatTimecode(s.start_ms),
  end: formatTimecode(s.end_ms),
  hotspot: hotspotOf(s),
  confidence: s.confidence == null ? null : Number(s.confidence),
  reason: (s.reason ?? null) as string | null,
  source: s.source as string,
  status: s.status as string,
  placement_id: (s.placement_id ?? null) as string | null,
  created_at: s.created_at as string,
});

const shotView = (s: any, i: number) => ({
  id: s.id as string,
  number: i + 1,
  start_ms: s.start_ms as number,
  end_ms: s.end_ms as number,
  start: formatTimecode(s.start_ms),
  end: formatTimecode(s.end_ms),
  still_path: (s.still_path ?? null) as string | null,
});

/* ==================== shots ==================== */

async function shotClash(
  videoId: string,
  start: number,
  end: number,
  selfId?: string
) {
  let q = supabaseAdmin
    .from("shots")
    .select("id,start_ms,end_ms")
    .eq("video_id", videoId)
    .lt("start_ms", end)
    .gt("end_ms", start);
  if (selfId) q = q.neq("id", selfId);
  const { data } = await q;
  return data ?? [];
}

router.get("/videos/:videoId/shots", async (req, res) => {
  const { data, error } = await supabaseAdmin
    .from("shots")
    .select("*")
    .eq("video_id", req.params.videoId)
    .order("start_ms");
  if (error) throw error;
  res.json((data ?? []).map(shotView));
});

router.post(
  "/videos/:videoId/shots",
  requirePermission("film:write"),
  async (req, res) => {
    const body = z
      .object({ start: timeInput, end: timeInput })
      .safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    const film = await filmOf(req.params.videoId);
    if (!film) return res.status(404).json({ message: "Film not found" });

    const { start, end } = body.data;
    if (end <= start)
      return res
        .status(400)
        .json({ message: "A shot must end after it starts" });
    if (film.runtime_ms && end > film.runtime_ms)
      return res
        .status(400)
        .json({
          message: `The shot ends after the end of the film (${film.runtime_ms} ms)`,
        });
    const clash = await shotClash(film.id, start, end);
    if (clash.length)
      return res
        .status(409)
        .json({ message: "This shot overlaps another shot", conflicts: clash });

    const { data, error } = await supabaseAdmin
      .from("shots")
      .insert({ video_id: film.id, start_ms: start, end_ms: end })
      .select()
      .single();
    if (error) return dbFail(res, error);
    res.status(201).json(shotView(data, 0));
  }
);

// used by the pipeline: many shots at once, optionally replacing all existing ones
router.post(
  "/videos/:videoId/shots/bulk",
  requirePermission("film:write"),
  async (req: AuthRequest, res) => {
    const body = z
      .object({
        replace: z.boolean().optional(),
        shots: z
          .array(z.object({ start: timeInput, end: timeInput }))
          .min(1)
          .max(5000),
      })
      .safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    const film = await filmOf(req.params.videoId);
    if (!film) return res.status(404).json({ message: "Film not found" });

    const list = [...body.data.shots].sort((a, b) => a.start - b.start);
    for (let i = 0; i < list.length; i++) {
      if (list[i].end <= list[i].start)
        return res
          .status(400)
          .json({ message: `Shot ${i + 1} must end after it starts` });
      if (i > 0 && list[i].start < list[i - 1].end)
        return res
          .status(400)
          .json({ message: `Shots ${i} and ${i + 1} overlap` });
      if (film.runtime_ms && list[i].end > film.runtime_ms)
        return res
          .status(400)
          .json({ message: `Shot ${i + 1} ends after the end of the film` });
    }

    if (body.data.replace) {
      const { error } = await supabaseAdmin
        .from("shots")
        .delete()
        .eq("video_id", film.id);
      if (error) return dbFail(res, error);
    } else {
      const { data: existing } = await supabaseAdmin
        .from("shots")
        .select("start_ms,end_ms")
        .eq("video_id", film.id);
      const clash = list.find((s) =>
        (existing ?? []).some(
          (e: any) => s.start < e.end_ms && s.end > e.start_ms
        )
      );
      if (clash)
        return res
          .status(409)
          .json({
            message:
              "Some shots overlap shots that already exist. Send replace: true to replace them all.",
          });
    }

    for (let i = 0; i < list.length; i += 500) {
      const { error } = await supabaseAdmin
        .from("shots")
        .insert(
          list
            .slice(i, i + 500)
            .map((s) => ({
              video_id: film.id,
              start_ms: s.start,
              end_ms: s.end,
            }))
        );
      if (error) return dbFail(res, error);
    }

    await audit(req, {
      action: "timeline.shots.bulk",
      entityType: "film",
      entityId: film.id,
      filmId: film.id,
      summary: `${body.data.replace ? "Replaced" : "Added"} ${
        list.length
      } shots`,
      after: { shots: list.length, replace: !!body.data.replace },
    });
    res.status(201).json({ created: list.length });
  }
);

router.patch(
  "/shots/:id",
  requirePermission("film:write"),
  async (req, res) => {
    const body = z
      .object({ start: timeInput.optional(), end: timeInput.optional() })
      .safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    if (body.data.start === undefined && body.data.end === undefined)
      return res.status(400).json({ message: "Send start, end or both" });

    const { data: shot } = await supabaseAdmin
      .from("shots")
      .select("*")
      .eq("id", req.params.id)
      .maybeSingle();
    if (!shot) return res.status(404).json({ message: "Shot not found" });

    const start = body.data.start ?? shot.start_ms;
    const end = body.data.end ?? shot.end_ms;
    if (end <= start)
      return res
        .status(400)
        .json({ message: "A shot must end after it starts" });
    const clash = await shotClash(shot.video_id, start, end, shot.id);
    if (clash.length)
      return res
        .status(409)
        .json({ message: "This shot overlaps another shot", conflicts: clash });

    const { data, error } = await supabaseAdmin
      .from("shots")
      .update({ start_ms: start, end_ms: end })
      .eq("id", shot.id)
      .select()
      .single();
    if (error) return dbFail(res, error);
    const placements = await refreshResolved(shot.video_id);
    res.json({ ...shotView(data, 0), placements_refreshed: placements });
  }
);

router.delete(
  "/shots/:id",
  requirePermission("film:write"),
  async (req, res) => {
    const { error } = await supabaseAdmin
      .from("shots")
      .delete()
      .eq("id", req.params.id);
    if (error) return dbFail(res, error);
    res.status(204).send();
  }
);

/* ==================== placements ==================== */

// the studio timeline: every card of the film with its placements and pending suggestions
router.get("/videos/:videoId/placements", async (req, res) => {
  const q = z
    .object({ locale: z.enum(LOCALES).default("en") })
    .safeParse(req.query);
  if (!q.success) return res.status(400).json(q.error.flatten());
  const film = await filmOf(req.params.videoId);
  if (!film) return res.status(404).json({ message: "Film not found" });

  const [placements, items, suggestions, media, scenes] = await Promise.all([
    supabaseAdmin
      .from("placements")
      .select("*")
      .eq("video_id", film.id)
      .order("start_ms"),
    supabaseAdmin
      .from("content_items")
      .select(
        "id,anchor_ms,sort_order,card:cards(kind),translations:content_translations(locale,status,current_version_id,live_version_id)"
      )
      .eq("video_id", film.id)
      .eq("type", "card")
      .order("anchor_ms", { ascending: true, nullsFirst: false })
      .order("sort_order")
      .order("created_at"),
    supabaseAdmin
      .from("card_suggestions")
      .select("*")
      .eq("video_id", film.id)
      .eq("status", "pending")
      .order("confidence", { ascending: false, nullsFirst: false }),
    film.media_asset_id
      ? supabaseAdmin
          .from("media_assets")
          .select("status,duration_seconds")
          .eq("id", film.media_asset_id)
          .maybeSingle()
      : Promise.resolve({ data: null as any }),
    supabaseAdmin
      .from("scenes")
      .select("id,start_ms,end_ms,titles:scene_translations(locale,title)")
      .eq("video_id", film.id)
      .order("start_ms"),
  ]);
  for (const r of [placements, items, suggestions, scenes])
    if (r.error) throw r.error;

  const rows = (items.data ?? []) as any[];
  const shown = (i: any) =>
    i.translations.find((t: any) => t.locale === q.data.locale) ??
    i.translations.find((t: any) => t.locale === "en");
  const versions = await versionsByIds(
    rows.map((i) => shown(i)?.current_version_id)
  );

  res.json({
    film: {
      id: film.id,
      title: film.title,
      runtime_ms: film.runtime_ms,
      video_ready: media.data?.status === "ready",
      duration_ms: media.data?.duration_seconds
        ? Math.round(Number(media.data.duration_seconds) * 1000)
        : null,
      play_url: `/api/videos/${film.id}/play`,
    },
    locale: q.data.locale,
    scenes: (scenes.data ?? []).map((s: any) => {
      const t =
        s.titles.find((x: any) => x.locale === q.data.locale) ??
        s.titles.find((x: any) => x.locale === "en");
      return {
        id: s.id,
        start_ms: s.start_ms,
        end_ms: s.end_ms,
        title: t?.title ?? null,
      };
    }),
    pending_suggestions: (suggestions.data ?? []).length,
    cards: rows.map((i) => {
      const t = shown(i);
      const card = Array.isArray(i.card) ? i.card[0] : i.card;
      return {
        id: i.id,
        title: titleOf("card", versions.get(t?.current_version_id)?.data),
        kind: card?.kind ?? null,
        state: t ? translationState(t) : null,
        anchor_ms: i.anchor_ms,
        placements: (placements.data ?? [])
          .filter((p: any) => p.card_id === i.id)
          .map(placementView),
        suggestions: (suggestions.data ?? [])
          .filter((s: any) => s.card_id === i.id)
          .map(suggestionView),
      };
    }),
  });
});

const createBody = z.object({
  card_id: uuid,
  layer: layerEnum.optional(),
  anchor: anchorSchema,
  hotspot: hotspotSchema.nullable().optional(),
  snap: z.boolean().optional(),
});

// pause, pin
router.post(
  "/videos/:videoId/placements",
  requirePermission("placement:edit"),
  async (req: AuthRequest, res) => {
    const body = createBody.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    const film = await filmOf(req.params.videoId);
    if (!film) return res.status(404).json({ message: "Film not found" });

    const r = await resolvePlacement(
      film.id,
      body.data.anchor,
      body.data.layer,
      body.data.snap === true
    );
    if (!r.ok) return res.status(r.status).json({ message: r.message });
    if (body.data.hotspot && r.value.layer === "in_scene")
      return res
        .status(400)
        .json({ message: "In This Scene cards cannot have a hotspot" });

    const { data, error } = await supabaseAdmin
      .from("placements")
      .insert({
        video_id: film.id,
        card_id: body.data.card_id,
        ...r.value,
        hotspot_x: body.data.hotspot ? round5(body.data.hotspot.x) : null,
        hotspot_y: body.data.hotspot ? round5(body.data.hotspot.y) : null,
        source: "human",
        created_by: req.user!.id,
      })
      .select()
      .single();
    if (error) return dbFail(res, error);

    await audit(req, {
      action: "placement.create",
      entityType: "placement",
      entityId: data.id,
      filmId: film.id,
      summary: `Placed card ${data.card_id} at ${formatTimecode(
        data.start_ms
      )}`,
      after: {
        card_id: data.card_id,
        layer: data.layer,
        start_ms: data.start_ms,
        end_ms: data.end_ms,
        hotspot: hotspotOf(data),
      },
    });
    res.status(201).json(placementView(data));
  }
);

// drag (hotspot), move (anchor or time), change layer
router.patch(
  "/placements/:id",
  requirePermission("placement:edit"),
  async (req: AuthRequest, res) => {
    const body = z
      .object({
        layer: layerEnum.optional(),
        anchor: anchorSchema.optional(),
        hotspot: hotspotSchema.nullable().optional(),
        snap: z.boolean().optional(),
      })
      .safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());

    const { data: pl } = await supabaseAdmin
      .from("placements")
      .select("*")
      .eq("id", req.params.id)
      .maybeSingle();
    if (!pl) return res.status(404).json({ message: "Placement not found" });

    const fields: Record<string, unknown> = {};
    if (body.data.anchor !== undefined || body.data.layer !== undefined) {
      const r = await resolvePlacement(
        pl.video_id,
        body.data.anchor ?? anchorOfRow(pl),
        body.data.layer ?? (body.data.anchor ? undefined : pl.layer),
        body.data.snap === true
      );
      if (!r.ok) return res.status(r.status).json({ message: r.message });
      Object.assign(fields, r.value, { broken: false, broken_reason: null });
    }

    const finalLayer = (fields.layer as string | undefined) ?? pl.layer;
    if (body.data.hotspot !== undefined) {
      if (body.data.hotspot && finalLayer === "in_scene")
        return res
          .status(400)
          .json({ message: "In This Scene cards cannot have a hotspot" });
      fields.hotspot_x = body.data.hotspot ? round5(body.data.hotspot.x) : null;
      fields.hotspot_y = body.data.hotspot ? round5(body.data.hotspot.y) : null;
    } else if (finalLayer === "in_scene" && pl.hotspot_x != null) {
      fields.hotspot_x = null; // moving to the scene layer drops the pin
      fields.hotspot_y = null;
    }
    if (!Object.keys(fields).length)
      return res.status(400).json({ message: "Nothing to change" });

    const { data, error } = await supabaseAdmin
      .from("placements")
      .update(fields)
      .eq("id", pl.id)
      .select()
      .single();
    if (error) return dbFail(res, error);

    await audit(req, {
      action: "placement.update",
      entityType: "placement",
      entityId: pl.id,
      filmId: pl.video_id,
      summary: `Updated placement of card ${pl.card_id}`,
      before: {
        layer: pl.layer,
        start_ms: pl.start_ms,
        end_ms: pl.end_ms,
        hotspot: hotspotOf(pl),
      },
      after: {
        layer: data.layer,
        start_ms: data.start_ms,
        end_ms: data.end_ms,
        hotspot: hotspotOf(data),
      },
    });
    res.json(placementView(data));
  }
);

router.delete(
  "/placements/:id",
  requirePermission("placement:edit"),
  async (req: AuthRequest, res) => {
    const { data: pl } = await supabaseAdmin
      .from("placements")
      .select("*")
      .eq("id", req.params.id)
      .maybeSingle();
    if (!pl) return res.status(404).json({ message: "Placement not found" });
    const { error } = await supabaseAdmin
      .from("placements")
      .delete()
      .eq("id", pl.id);
    if (error) return dbFail(res, error);
    await audit(req, {
      action: "placement.delete",
      entityType: "placement",
      entityId: pl.id,
      filmId: pl.video_id,
      summary: `Removed a placement of card ${pl.card_id}`,
      before: {
        layer: pl.layer,
        start_ms: pl.start_ms,
        end_ms: pl.end_ms,
        hotspot: hotspotOf(pl),
      },
    });
    res.status(204).send();
  }
);

/* ==================== AI suggestions ==================== */

const suggestionInput = z.object({
  card_id: uuid,
  layer: layerEnum.optional(),
  anchor: anchorSchema,
  hotspot: hotspotSchema.nullable().optional(),
  confidence: z.number().min(0).max(1).optional(),
  reason: z.string().max(1000).optional(),
});

// the AI agent runs under a Tech account
router.post(
  "/videos/:videoId/suggestions",
  requirePermission("placement:suggest"),
  async (req: AuthRequest, res) => {
    const body = z
      .object({
        source: z.string().min(1).max(60).default("ai"),
        snap: z.boolean().optional(),
        suggestions: z.array(suggestionInput).min(1).max(100),
      })
      .safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    const film = await filmOf(req.params.videoId);
    if (!film) return res.status(404).json({ message: "Film not found" });

    const ids = [...new Set(body.data.suggestions.map((s) => s.card_id))];
    const { data: cards } = await supabaseAdmin
      .from("content_items")
      .select("id")
      .eq("video_id", film.id)
      .eq("type", "card")
      .in("id", ids);
    const found = new Set((cards ?? []).map((c: any) => c.id));
    const missing = ids.filter((i) => !found.has(i));
    if (missing.length)
      return res
        .status(400)
        .json({ message: "Some cards do not exist in this film", missing });

    const rows: any[] = [];
    const errors: { index: number; message: string }[] = [];
    for (const [index, s] of body.data.suggestions.entries()) {
      const r = await resolvePlacement(
        film.id,
        s.anchor,
        s.layer,
        body.data.snap === true
      );
      if (!r.ok) {
        errors.push({ index, message: r.message });
        continue;
      }
      if (s.hotspot && r.value.layer === "in_scene") {
        errors.push({
          index,
          message: "In This Scene cards cannot have a hotspot",
        });
        continue;
      }
      rows.push({
        video_id: film.id,
        card_id: s.card_id,
        ...r.value,
        hotspot_x: s.hotspot ? round5(s.hotspot.x) : null,
        hotspot_y: s.hotspot ? round5(s.hotspot.y) : null,
        confidence: s.confidence ?? null,
        reason: s.reason ?? null,
        source: body.data.source,
        created_by: req.user!.id,
      });
    }
    if (errors.length)
      return res
        .status(400)
        .json({
          message: "Some suggestions are invalid, so none were saved",
          errors,
        });

    const { data: created, error } = await supabaseAdmin
      .from("card_suggestions")
      .insert(rows)
      .select();
    if (error) return dbFail(res, error);

    // a new batch from the same source replaces its older pending suggestions for these cards
    const newIds = (created ?? []).map((c: any) => c.id as string);
    const { data: old } = await supabaseAdmin
      .from("card_suggestions")
      .update({ status: "superseded", decided_at: new Date().toISOString() })
      .in("card_id", ids)
      .eq("source", body.data.source)
      .eq("status", "pending")
      .not("id", "in", `(${newIds.join(",")})`)
      .select("id");

    await audit(req, {
      action: "placement.suggestions.create",
      entityType: "card_suggestion",
      filmId: film.id,
      summary: `Added ${newIds.length} suggestion(s) from ${body.data.source}`,
      after: { ids: newIds, superseded: (old ?? []).length },
    });
    res
      .status(201)
      .json({
        created: newIds.length,
        superseded: (old ?? []).length,
        items: (created ?? []).map(suggestionView),
      });
  }
);

router.get(
  "/videos/:videoId/suggestions",
  requirePermission("placement:edit", "placement:suggest"),
  async (req, res) => {
    const q = z
      .object({
        status: z
          .enum([
            "pending",
            "accepted",
            "moved",
            "rejected",
            "superseded",
            "all",
          ])
          .default("pending"),
      })
      .safeParse(req.query);
    if (!q.success) return res.status(400).json(q.error.flatten());

    let query = supabaseAdmin
      .from("card_suggestions")
      .select("*")
      .eq("video_id", req.params.videoId)
      .order("created_at", { ascending: false })
      .limit(200);
    if (q.data.status !== "all") query = query.eq("status", q.data.status);
    const { data, error } = await query;
    if (error) throw error;
    res.json((data ?? []).map(suggestionView));
  }
);

// accept as suggested, or send a new anchor, layer or hotspot to MOVE it
router.post(
  "/suggestions/:id/accept",
  requirePermission("placement:edit"),
  async (req: AuthRequest, res) => {
    const body = z
      .object({
        layer: layerEnum.optional(),
        anchor: anchorSchema.optional(),
        hotspot: hotspotSchema.nullable().optional(),
        snap: z.boolean().optional(),
        note: z.string().max(500).optional(),
      })
      .safeParse(req.body ?? {});
    if (!body.success) return res.status(400).json(body.error.flatten());

    const { data: s } = await supabaseAdmin
      .from("card_suggestions")
      .select("*")
      .eq("id", req.params.id)
      .maybeSingle();
    if (!s) return res.status(404).json({ message: "Suggestion not found" });
    if (s.status !== "pending")
      return res
        .status(409)
        .json({ message: "This suggestion was already decided" });

    // resolved again now, in case scenes, shots or subtitles changed since it was made
    const r = await resolvePlacement(
      s.video_id,
      body.data.anchor ?? anchorOfRow(s),
      body.data.layer ?? (body.data.anchor ? undefined : s.layer),
      body.data.snap === true
    );
    if (!r.ok) return res.status(r.status).json({ message: r.message });

    let hotspot =
      body.data.hotspot !== undefined ? body.data.hotspot : hotspotOf(s);
    if (r.value.layer === "in_scene") {
      if (body.data.hotspot)
        return res
          .status(400)
          .json({ message: "In This Scene cards cannot have a hotspot" });
      hotspot = null;
    }

    const v = r.value;
    const was = hotspotOf(s);
    const moved =
      v.start_ms !== s.start_ms ||
      v.end_ms !== s.end_ms ||
      v.layer !== s.layer ||
      v.anchor_type !== s.anchor_type ||
      (v.anchor_scene_id ?? null) !== (s.anchor_scene_id ?? null) ||
      (v.anchor_shot_id ?? null) !== (s.anchor_shot_id ?? null) ||
      (v.anchor_line_no ?? null) !== (s.anchor_line_no ?? null) ||
      (hotspot?.x ?? null) !== (was?.x ?? null) ||
      (hotspot?.y ?? null) !== (was?.y ?? null);

    const { data, error } = await supabaseAdmin.rpc("card_suggestion_decide", {
      p_suggestion_id: s.id,
      p_action: "accept",
      p_final: {
        ...v,
        hotspot_x: hotspot ? round5(hotspot.x) : null,
        hotspot_y: hotspot ? round5(hotspot.y) : null,
      },
      p_moved: moved,
      p_note: body.data.note ?? null,
      p_actor_id: req.user!.id,
      p_actor_email: req.user!.email ?? null,
      p_actor_roles: req.user!.roles,
    });
    if (error) return dbFail(res, error);
    res.locals.audited = true;

    const done = first(data);
    const { data: placement } = await supabaseAdmin
      .from("placements")
      .select("*")
      .eq("id", done.placement_id)
      .maybeSingle();
    res.json({
      decision: done.status,
      suggestion: suggestionView(done),
      placement: placement ? placementView(placement) : null,
    });
  }
);

router.post(
  "/suggestions/:id/reject",
  requirePermission("placement:edit"),
  async (req: AuthRequest, res) => {
    const body = z
      .object({ note: z.string().max(500).optional() })
      .safeParse(req.body ?? {});
    if (!body.success) return res.status(400).json(body.error.flatten());

    const { data, error } = await supabaseAdmin.rpc("card_suggestion_decide", {
      p_suggestion_id: req.params.id,
      p_action: "reject",
      p_final: null,
      p_moved: false,
      p_note: body.data.note ?? null,
      p_actor_id: req.user!.id,
      p_actor_email: req.user!.email ?? null,
      p_actor_roles: req.user!.roles,
    });
    if (error) return dbFail(res, error);
    res.locals.audited = true;
    res.json({ decision: "rejected", suggestion: suggestionView(first(data)) });
  }
);

/* ==================== validation and preview ==================== */

router.post("/videos/:videoId/timeline/validate", async (req, res) => {
  const film = await filmOf(req.params.videoId);
  if (!film) return res.status(404).json({ message: "Film not found" });
  res.json(await validateTimeline(film));
});

// preview any language; source=working shows what is being edited, source=live what viewers see
router.get("/videos/:videoId/timeline", async (req, res) => {
  const q = z
    .object({
      locale: z.enum(LOCALES).default("en"),
      source: z.enum(["working", "live"]).default("working"),
    })
    .safeParse(req.query);
  if (!q.success) return res.status(400).json(q.error.flatten());
  const film = await filmOf(req.params.videoId);
  if (!film) return res.status(404).json({ message: "Film not found" });
  res.json(await buildTimeline(film, q.data.locale, q.data.source));
});

export default router;
