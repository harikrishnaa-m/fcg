// import { Router, Response } from "express";
// import { z } from "zod";
// import { supabaseAdmin } from "../../config/supabase";
// import { AuthRequest, requirePermission } from "../../middleware/auth";
// import { uuidParam } from "../../middleware/validate";
// import { audit } from "../../services/audit";
// import {
//   LOCALES,
//   titleOf,
//   translationState,
//   versionsByIds,
// } from "../../services/content.service";
// import { formatTimestamp, parseTimestamp } from "../../utils/time";

// const router = Router();
// router.param("id", uuidParam);
// router.param("videoId", uuidParam);

// const timestamp = z
//   .union([
//     z.number().min(0),
//     z.string().regex(/^\d{1,2}(:\d{2}){1,2}$/, "use mm:ss or h:mm:ss"),
//   ])
//   .transform(parseTimestamp);
// const percent = z.number().min(0).max(100);

// const suggestionInput = z.object({
//   card_id: z.string().uuid(),
//   time: timestamp,
//   x: percent,
//   y: percent,
//   confidence: z.number().min(0).max(1).optional(),
//   reason: z.string().max(1000).optional(),
// });
// const bulk = z.object({
//   source: z.string().min(1).max(60).default("ai"),
//   suggestions: z.array(suggestionInput).min(1).max(100),
// });

// function rpcError(res: Response, error: { code?: string; message: string }) {
//   const status = (
//     { P0404: 404, P0409: 409, "23514": 400, "22003": 400 } as Record<
//       string,
//       number
//     >
//   )[error.code ?? ""];
//   if (!status) {
//     console.error("RPC failed:", error);
//     return res.status(500).json({ message: "Internal server error" });
//   }
//   return res
//     .status(status)
//     .json({
//       message:
//         status === 400 ? "A time or position is out of range" : error.message,
//     });
// }

// const first = (d: any) => (Array.isArray(d) ? d[0] : d);

// /* ---------- timeline: every card of a film with its position and pending suggestions ---------- */
// router.get("/videos/:videoId/placements", async (req, res) => {
//   const q = z
//     .object({ locale: z.enum(LOCALES).default("en") })
//     .safeParse(req.query);
//   if (!q.success) return res.status(400).json(q.error.flatten());

//   const { data: film } = await supabaseAdmin
//     .from("videos")
//     .select("id,title,status,media_asset_id")
//     .eq("id", req.params.videoId)
//     .maybeSingle();
//   if (!film) return res.status(404).json({ message: "Film not found" });

//   const [items, media, sugg] = await Promise.all([
//     supabaseAdmin
//       .from("content_items")
//       .select(
//         "id,anchor_seconds,sort_order,card:cards(*),translations:content_translations(locale,status,current_version_id,live_version_id)"
//       )
//       .eq("video_id", film.id)
//       .eq("type", "card")
//       .order("anchor_seconds", { ascending: true, nullsFirst: false })
//       .order("sort_order")
//       .order("created_at"),
//     film.media_asset_id
//       ? supabaseAdmin
//           .from("media_assets")
//           .select("status,duration_seconds")
//           .eq("id", film.media_asset_id)
//           .maybeSingle()
//       : Promise.resolve({ data: null as any }),
//     supabaseAdmin
//       .from("card_suggestions")
//       .select("*")
//       .eq("video_id", film.id)
//       .eq("status", "pending")
//       .order("confidence", { ascending: false, nullsFirst: false }),
//   ]);
//   if (items.error) throw items.error;

//   const rows = (items.data ?? []) as any[];
//   const shown = (i: any) =>
//     i.translations.find((t: any) => t.locale === q.data.locale) ??
//     i.translations.find((t: any) => t.locale === "en");
//   const versions = await versionsByIds(
//     rows.map((i) => shown(i)?.current_version_id)
//   );

//   const byCard = new Map<string, any[]>();
//   for (const s of sugg.data ?? []) {
//     byCard.set(s.card_id, [...(byCard.get(s.card_id) ?? []), s]);
//   }

//   res.json({
//     film: {
//       id: film.id,
//       title: film.title,
//       video_ready: media.data?.status === "ready",
//       duration_seconds: media.data?.duration_seconds ?? null,
//       play_url: `/api/videos/${film.id}/play`, // staff can play drafts; use it to drive the player
//     },
//     locale: q.data.locale,
//     pending_suggestions: (sugg.data ?? []).length,
//     cards: rows.map((i) => {
//       const card = Array.isArray(i.card) ? i.card[0] : i.card;
//       const t = shown(i);
//       return {
//         id: i.id,
//         title: titleOf("card", versions.get(t?.current_version_id)?.data),
//         kind: card?.kind ?? null,
//         state: t ? translationState(t) : null,
//         appears_at:
//           i.anchor_seconds == null ? null : formatTimestamp(i.anchor_seconds),
//         anchor_seconds: i.anchor_seconds,
//         hotspot:
//           card?.hotspot_x == null
//             ? null
//             : { x: Number(card.hotspot_x), y: Number(card.hotspot_y) },
//         visible_seconds: card?.visible_seconds ?? null,
//         pinned: card?.hotspot_x != null,
//         suggestions: byCard.get(i.id) ?? [],
//       };
//     }),
//   });
// });

// /* ---------- AI agent submits suggestions (run it under a Tech account) ---------- */
// router.post(
//   "/videos/:videoId/suggestions",
//   requirePermission("placement:suggest"),
//   async (req: AuthRequest, res) => {
//     const body = bulk.safeParse(req.body);
//     if (!body.success) return res.status(400).json(body.error.flatten());

//     const { data: film } = await supabaseAdmin
//       .from("videos")
//       .select("id")
//       .eq("id", req.params.videoId)
//       .maybeSingle();
//     if (!film) return res.status(404).json({ message: "Film not found" });

//     const ids = [...new Set(body.data.suggestions.map((s) => s.card_id))];
//     const { data: cards } = await supabaseAdmin
//       .from("content_items")
//       .select("id")
//       .eq("video_id", film.id)
//       .eq("type", "card")
//       .in("id", ids);
//     const found = new Set((cards ?? []).map((c: any) => c.id));
//     const missing = ids.filter((i) => !found.has(i));
//     if (missing.length)
//       return res
//         .status(400)
//         .json({ message: "Some cards do not exist in this film", missing });

//     const rows = body.data.suggestions.map((s) => ({
//       video_id: film.id,
//       card_id: s.card_id,
//       suggested_seconds: s.time,
//       hotspot_x: s.x,
//       hotspot_y: s.y,
//       confidence: s.confidence ?? null,
//       reason: s.reason ?? null,
//       source: body.data.source,
//       created_by: req.user!.id,
//     }));
//     const { data: created, error } = await supabaseAdmin
//       .from("card_suggestions")
//       .insert(rows)
//       .select();
//     if (error) return res.status(400).json({ message: error.message });

//     // older pending suggestions for the same cards are replaced by the new ones
//     const newIds = (created ?? []).map((c: any) => c.id);
//     const { data: old } = await supabaseAdmin
//       .from("card_suggestions")
//       .update({ status: "superseded", decided_at: new Date().toISOString() })
//       .in("card_id", ids)
//       .eq("status", "pending")
//       .not("id", "in", `(${newIds.join(",")})`)
//       .select("id");

//     await audit(req, {
//       action: "placement.suggestions.create",
//       entityType: "card_suggestion",
//       filmId: film.id,
//       summary: `Added ${newIds.length} suggestion(s) from ${body.data.source}`,
//       after: { ids: newIds, superseded: (old ?? []).length },
//     });
//     res
//       .status(201)
//       .json({
//         created: newIds.length,
//         superseded: (old ?? []).length,
//         items: created,
//       });
//   }
// );

// router.get(
//   "/videos/:videoId/suggestions",
//   requirePermission("placement:edit", "placement:suggest"),
//   async (req, res) => {
//     const q = z
//       .object({
//         status: z
//           .enum([
//             "pending",
//             "accepted",
//             "moved",
//             "rejected",
//             "superseded",
//             "all",
//           ])
//           .default("pending"),
//       })
//       .safeParse(req.query);
//     if (!q.success) return res.status(400).json(q.error.flatten());

//     let query = supabaseAdmin
//       .from("card_suggestions")
//       .select("*")
//       .eq("video_id", req.params.videoId)
//       .order("created_at", { ascending: false })
//       .limit(200);
//     if (q.data.status !== "all") query = query.eq("status", q.data.status);

//     const { data, error } = await query;
//     if (error) throw error;
//     res.json(data ?? []);
//   }
// );

// /* ---------- a person decides ---------- */

// // accept as suggested, or send time / x / y to MOVE it (the card then gets your values)
// router.post(
//   "/suggestions/:id/accept",
//   requirePermission("placement:edit"),
//   async (req: AuthRequest, res) => {
//     const body = z
//       .object({
//         time: timestamp.optional(),
//         x: percent.optional(),
//         y: percent.optional(),
//         note: z.string().max(500).optional(),
//       })
//       .safeParse(req.body ?? {});
//     if (!body.success) return res.status(400).json(body.error.flatten());

//     const { data, error } = await supabaseAdmin.rpc("card_suggestion_decide", {
//       p_suggestion_id: req.params.id,
//       p_action: "accept",
//       p_seconds: body.data.time ?? null,
//       p_x: body.data.x ?? null,
//       p_y: body.data.y ?? null,
//       p_note: body.data.note ?? null,
//       p_actor_id: req.user!.id,
//       p_actor_email: req.user!.email ?? null,
//       p_actor_roles: req.user!.roles,
//     });
//     if (error) return rpcError(res, error);
//     res.locals.audited = true;

//     const s = first(data);
//     res.json({
//       decision: s.status, // accepted, or moved when you changed the values
//       suggestion: s,
//       card: {
//         id: s.card_id,
//         appears_at: formatTimestamp(s.final_seconds),
//         anchor_seconds: s.final_seconds,
//         hotspot: { x: Number(s.final_x), y: Number(s.final_y) },
//       },
//     });
//   }
// );

// router.post(
//   "/suggestions/:id/reject",
//   requirePermission("placement:edit"),
//   async (req: AuthRequest, res) => {
//     const body = z
//       .object({ note: z.string().max(500).optional() })
//       .safeParse(req.body ?? {});
//     if (!body.success) return res.status(400).json(body.error.flatten());

//     const { data, error } = await supabaseAdmin.rpc("card_suggestion_decide", {
//       p_suggestion_id: req.params.id,
//       p_action: "reject",
//       p_seconds: null,
//       p_x: null,
//       p_y: null,
//       p_note: body.data.note ?? null,
//       p_actor_id: req.user!.id,
//       p_actor_email: req.user!.email ?? null,
//       p_actor_roles: req.user!.roles,
//     });
//     if (error) return rpcError(res, error);
//     res.locals.audited = true;
//     res.json({ decision: "rejected", suggestion: first(data) });
//   }
// );

// export default router;
