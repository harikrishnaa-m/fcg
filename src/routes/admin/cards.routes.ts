// import { Router } from "express";
// import { z } from "zod";
// import { supabaseAdmin } from "../../config/supabase";
// import { AuthRequest, requirePermission } from "../../middleware/auth";
// import { HttpError } from "../../middleware/error";
// import { uuidParam } from "../../middleware/validate";
// import { can, Permission } from "../../services/permissions";
// import {
//   LOCALES,
//   KINDS,
//   NEXT_STAGE,
//   parseTimestamp,
//   presentCard,
//   sameWording,
//   stateOf,
//   reviewProblems,
//   wordingOf,
// } from "../../services/cards.service";

// const router = Router();
// router.param("id", uuidParam);
// router.param("videoId", uuidParam);
// router.param("locale", (_req, res, next, value) =>
//   (LOCALES as readonly string[]).includes(value)
//     ? next()
//     : res
//         .status(400)
//         .json({ message: `locale must be one of: ${LOCALES.join(", ")}` })
// );

// // anyone entering the cards area needs at least one content role
// router.use(
//   ["/cards", "/videos/:videoId/cards"],
//   requirePermission(
//     "content:write",
//     "content:translate",
//     "placement:edit",
//     "review:fact_check",
//     "review:theology",
//     "content:approve"
//   )
// );

// const STAGE_PERMISSION: Record<string, Permission[]> = {
//   draft: ["content:write", "content:translate"],
//   fact_check: ["review:fact_check"],
//   theology: ["review:theology"],
//   final_signoff: ["content:approve"],
// };
// const canActOnStage = (req: AuthRequest<any>, status: string) =>
//   (STAGE_PERMISSION[status] ?? []).some((p) => can(req.user?.roles ?? [], p));

// /* ---------- schemas ---------- */
// const uuid = z.string().uuid();
// const timestamp = z
//   .union([
//     z.number().int().min(0),
//     z.string().regex(/^\d{1,2}(:\d{2}){1,2}$/, "use mm:ss or h:mm:ss"),
//   ])
//   .transform(parseTimestamp);

// const placement = z.object({
//   kind: z.enum(KINDS),
//   appears_at: timestamp,
//   picture_url: z.string().url().nullable(),
//   picture_label: z.string().max(100).nullable(),
//   picture_zoom: z.enum(["cover", "contain"]),
//   focus: z.object({
//     x: z.number().min(0).max(100),
//     y: z.number().min(0).max(100),
//   }),
//   linked_article_id: uuid.nullable(),
//   linked_extra_id: uuid.nullable(),
//   related_card_ids: z.array(uuid).max(20),
// });

// const cardCreate = placement.partial().extend({
//   kind: placement.shape.kind,
//   appears_at: placement.shape.appears_at,
// });

// const wording = z.object({
//   title: z.string().min(1).max(200),
//   subtitle: z.string().max(300).nullable(),
//   overview: z.array(z.string().min(1).max(2000)).max(10),
//   on_screen: z.string().max(1000).nullable(),
//   facts: z
//     .array(
//       z.object({
//         label: z.string().min(1).max(80),
//         value: z.string().min(1).max(300),
//       })
//     )
//     .max(12),
//   questions: z.array(z.string().min(1).max(500)).max(10),
//   sources: z
//     .array(
//       z.object({
//         type: z.string().min(1).max(30),
//         reference: z.string().min(1).max(200),
//         why: z.string().max(1000).optional(),
//         passage: z.string().max(3000).optional(),
//       })
//     )
//     .max(20),
// });
// const wordingPatch = wording.partial();

// const noteBody = z.object({ note: z.string().max(1000).optional() });

// /* ---------- helpers ---------- */
// function toColumns(p: any) {
//   const { appears_at, focus, related_card_ids: _ignored, ...rest } = p;
//   const out: any = { ...rest };
//   if (appears_at !== undefined) out.appears_at_seconds = appears_at;
//   if (focus) {
//     out.focus_x = focus.x;
//     out.focus_y = focus.y;
//   }
//   return out;
// }

// async function getCard(id: string) {
//   const { data, error } = await supabaseAdmin
//     .from("cards")
//     .select("*")
//     .eq("id", id)
//     .maybeSingle();
//   if (error) throw error;
//   return data;
// }

// async function getTranslation(cardId: string, locale: string) {
//   const { data, error } = await supabaseAdmin
//     .from("card_translations")
//     .select("*")
//     .eq("card_id", cardId)
//     .eq("locale", locale)
//     .maybeSingle();
//   if (error) throw error;
//   return data;
// }

// async function setRelations(cardId: string, videoId: string, ids: string[]) {
//   const unique = [...new Set(ids)].filter((i) => i !== cardId);
//   if (unique.length) {
//     const { data } = await supabaseAdmin
//       .from("cards")
//       .select("id")
//       .eq("video_id", videoId)
//       .in("id", unique);
//     if ((data?.length ?? 0) !== unique.length)
//       throw new HttpError(
//         400,
//         "Related cards must exist and belong to the same film"
//       );
//   }
//   await supabaseAdmin.from("card_relations").delete().eq("card_id", cardId);
//   if (unique.length) {
//     const { error } = await supabaseAdmin
//       .from("card_relations")
//       .insert(unique.map((r) => ({ card_id: cardId, related_card_id: r })));
//     if (error) throw error;
//   }
// }

// const logReview = (
//   translationId: string,
//   stage: string,
//   action: string,
//   actorId?: string,
//   note?: string
// ) =>
//   supabaseAdmin.from("card_reviews").insert({
//     translation_id: translationId,
//     stage,
//     action,
//     note,
//     actor_id: actorId,
//   });

// /* ---------- cards ---------- */

// // list all cards of a film (drafts included)
// router.get("/videos/:videoId/cards", async (req, res) => {
//   const locale = typeof req.query.locale === "string" ? req.query.locale : "en";
//   const { data, error } = await supabaseAdmin
//     .from("cards")
//     .select("*, translations:card_translations(*)")
//     .eq("video_id", req.params.videoId)
//     .order("appears_at_seconds");
//   if (error) throw error;

//   res.json(
//     (data ?? []).map((c: any) => ({
//       ...presentCard(c),
//       title:
//         (
//           c.translations.find((t: any) => t.locale === locale) ??
//           c.translations[0]
//         )?.title ?? null,
//       translations: c.translations.map((t: any) => ({
//         locale: t.locale,
//         status: t.status,
//         state: stateOf(t),
//       })),
//     }))
//   );
// });

// // create a card (placement only, wording comes from PUT .../translations/:locale)
// router.post(
//   "/videos/:videoId/cards",
//   requirePermission("content:write"),
//   async (req, res) => {
//     const parsed = cardCreate.safeParse(req.body);
//     if (!parsed.success) return res.status(400).json(parsed.error.flatten());

//     const { data: video } = await supabaseAdmin
//       .from("videos")
//       .select("id")
//       .eq("id", req.params.videoId)
//       .maybeSingle();
//     if (!video) return res.status(404).json({ message: "Film not found" });

//     const { data: card, error } = await supabaseAdmin
//       .from("cards")
//       .insert({ video_id: video.id, ...toColumns(parsed.data) })
//       .select()
//       .single();
//     if (error) return res.status(400).json({ message: error.message });

//     if (parsed.data.related_card_ids)
//       await setRelations(card.id, video.id, parsed.data.related_card_ids);
//     res.status(201).json(presentCard(card));
//   }
// );

// // one card with all its translations
// router.get("/cards/:id", async (req, res) => {
//   const card = await getCard(req.params.id);
//   if (!card) return res.status(404).json({ message: "Card not found" });

//   const [rels, translations] = await Promise.all([
//     supabaseAdmin
//       .from("card_relations")
//       .select("related_card_id")
//       .eq("card_id", card.id),
//     supabaseAdmin.from("card_translations").select("*").eq("card_id", card.id),
//   ]);

//   res.json({
//     ...presentCard(card),
//     related_card_ids: (rels.data ?? []).map((r: any) => r.related_card_id),
//     translations: (translations.data ?? []).map(({ published, ...t }: any) => ({
//       ...t,
//       state: stateOf({ ...t, published }),
//       is_live: !!published,
//     })),
//   });
// });

// // placement and connections: applied immediately, no review
// router.patch(
//   "/cards/:id",
//   requirePermission("content:write", "placement:edit"),
//   async (req, res) => {
//     const parsed = placement.partial().safeParse(req.body);
//     if (!parsed.success) return res.status(400).json(parsed.error.flatten());

//     const card = await getCard(req.params.id);
//     if (!card) return res.status(404).json({ message: "Card not found" });

//     const cols = toColumns(parsed.data);
//     let row = card;
//     if (Object.keys(cols).length) {
//       const { data, error } = await supabaseAdmin
//         .from("cards")
//         .update(cols)
//         .eq("id", card.id)
//         .select()
//         .single();
//       if (error) return res.status(400).json({ message: error.message });
//       row = data;
//     }
//     if (parsed.data.related_card_ids)
//       await setRelations(card.id, card.video_id, parsed.data.related_card_ids);
//     res.json(presentCard(row));
//   }
// );

// router.delete(
//   "/cards/:id",
//   requirePermission("content:delete"),
//   async (req, res) => {
//     const { error } = await supabaseAdmin
//       .from("cards")
//       .delete()
//       .eq("id", req.params.id);
//     if (error) return res.status(400).json({ message: error.message });
//     res.status(204).send();
//   }
// );

// /* ---------- translations (wording) ---------- */

// router.get("/cards/:id/translations/:locale", async (req, res) => {
//   const t = await getTranslation(req.params.id, req.params.locale);
//   if (!t)
//     return res
//       .status(404)
//       .json({ message: "No translation for this language yet" });

//   const { data: reviews } = await supabaseAdmin
//     .from("card_reviews")
//     .select("*")
//     .eq("translation_id", t.id)
//     .order("created_at", { ascending: false });

//   const { published, ...working } = t;
//   res.json({
//     ...working,
//     state: stateOf(t),
//     is_live: !!published,
//     live_version: published,
//     reviews,
//   });
// });

// // create or update wording. Changing wording sends it back to draft.
// router.put("/cards/:id/translations/:locale", async (req: AuthRequest, res) => {
//   const need: Permission =
//     req.params.locale === "en" ? "content:write" : "content:translate";
//   if (!can(req.user?.roles ?? [], need))
//     return res.status(403).json({ message: `Requires ${need}` });
//   const parsed = wordingPatch.safeParse(req.body);
//   if (!parsed.success) return res.status(400).json(parsed.error.flatten());

//   const card = await getCard(req.params.id);
//   if (!card) return res.status(404).json({ message: "Card not found" });

//   const existing = await getTranslation(card.id, req.params.locale);

//   if (!existing) {
//     if (!parsed.data.title)
//       return res
//         .status(400)
//         .json({ message: "title is required for a new translation" });
//     const { data, error } = await supabaseAdmin
//       .from("card_translations")
//       .insert({ card_id: card.id, locale: req.params.locale, ...parsed.data })
//       .select()
//       .single();
//     if (error) return res.status(400).json({ message: error.message });
//     const { published, ...rest } = data;
//     return res.status(201).json({ ...rest, state: stateOf(data) });
//   }

//   const patch: any = { ...parsed.data };
//   const changed = !sameWording(existing, { ...existing, ...parsed.data });
//   const resetting = changed && existing.status !== "draft";
//   if (resetting) patch.status = "draft";
//   if (!Object.keys(patch).length) {
//     const { published, ...rest } = existing;
//     return res.json({ ...rest, state: stateOf(existing) });
//   }

//   const { data, error } = await supabaseAdmin
//     .from("card_translations")
//     .update(patch)
//     .eq("id", existing.id)
//     .select()
//     .single();
//   if (error) return res.status(400).json({ message: error.message });

//   if (resetting)
//     await logReview(
//       existing.id,
//       existing.status,
//       "reset",
//       req.user?.id,
//       "Wording edited"
//     );
//   const { published, ...rest } = data;
//   res.json({ ...rest, state: stateOf(data) });
// });

// router.delete(
//   "/cards/:id/translations/:locale",
//   requirePermission("content:delete"),
//   async (req, res) => {
//     const { error } = await supabaseAdmin
//       .from("card_translations")
//       .delete()
//       .eq("card_id", req.params.id)
//       .eq("locale", req.params.locale);
//     if (error) return res.status(400).json({ message: error.message });
//     res.status(204).send();
//   }
// );

// /* ---------- review pipeline ---------- */

// // sign off the current stage and move to the next one
// router.post(
//   "/cards/:id/translations/:locale/advance",
//   async (req: AuthRequest, res) => {
//     const body = noteBody.safeParse(req.body ?? {});
//     if (!body.success) return res.status(400).json(body.error.flatten());

//     const t = await getTranslation(req.params.id, req.params.locale);
//     if (!t) return res.status(404).json({ message: "Translation not found" });

//     if (!canActOnStage(req, t.status))
//       return res
//         .status(403)
//         .json({ message: `Your role cannot sign off the "${t.status}" stage` });

//     const next = NEXT_STAGE[t.status as keyof typeof NEXT_STAGE];
//     if (!next)
//       return res
//         .status(409)
//         .json({ message: "Already fully signed off. Publish it instead." });

//     if (t.status === "draft") {
//       const problems = reviewProblems(t);
//       if (problems.length)
//         return res
//           .status(400)
//           .json({ message: "Not ready for review", problems });
//     }

//     const { data, error } = await supabaseAdmin
//       .from("card_translations")
//       .update({ status: next })
//       .eq("id", t.id)
//       .select()
//       .single();
//     if (error) return res.status(400).json({ message: error.message });

//     await logReview(t.id, t.status, "advance", req.user?.id, body.data.note);
//     res.json({ status: data.status, state: stateOf(data) });
//   }
// );

// // send back to draft with a reason
// router.post(
//   "/cards/:id/translations/:locale/reject",
//   async (req: AuthRequest, res) => {
//     const body = z
//       .object({ note: z.string().min(1).max(1000) })
//       .safeParse(req.body);
//     if (!body.success)
//       return res
//         .status(400)
//         .json({ message: "A note explaining the rejection is required" });

//     const t = await getTranslation(req.params.id, req.params.locale);
//     if (!t) return res.status(404).json({ message: "Translation not found" });
//     if (!canActOnStage(req, t.status))
//       return res
//         .status(403)
//         .json({ message: `Your role cannot sign off the "${t.status}" stage` });
//     if (t.status === "draft")
//       return res.status(409).json({ message: "Already a draft" });

//     const { data, error } = await supabaseAdmin
//       .from("card_translations")
//       .update({ status: "draft" })
//       .eq("id", t.id)
//       .select()
//       .single();
//     if (error) return res.status(400).json({ message: error.message });

//     await logReview(t.id, t.status, "reject", req.user?.id, body.data.note);
//     res.json({ status: data.status, state: stateOf(data) });
//   }
// );

// // make the signed-off wording visible to viewers
// router.post(
//   "/cards/:id/translations/:locale/publish",
//   requirePermission("content:approve"),
//   async (req: AuthRequest, res) => {
//     const t = await getTranslation(req.params.id, req.params.locale);
//     if (!t) return res.status(404).json({ message: "Translation not found" });
//     if (t.status !== "ready")
//       return res.status(409).json({
//         message: "Every review stage must be signed off before publishing",
//       });

//     const { data, error } = await supabaseAdmin
//       .from("card_translations")
//       .update({
//         published: wordingOf(t),
//         published_at: new Date().toISOString(),
//       })
//       .eq("id", t.id)
//       .select()
//       .single();
//     if (error) return res.status(400).json({ message: error.message });

//     await logReview(t.id, "ready", "publish", req.user?.id);
//     res.json({ state: stateOf(data), published_at: data.published_at });
//   }
// );

// router.post(
//   "/cards/:id/translations/:locale/unpublish",
//   requirePermission("content:approve"),
//   async (req: AuthRequest, res) => {
//     const t = await getTranslation(req.params.id, req.params.locale);
//     if (!t) return res.status(404).json({ message: "Translation not found" });

//     const { data, error } = await supabaseAdmin
//       .from("card_translations")
//       .update({ published: null, published_at: null })
//       .eq("id", t.id)
//       .select()
//       .single();
//     if (error) return res.status(400).json({ message: error.message });

//     await logReview(t.id, t.status, "unpublish", req.user?.id);
//     res.json({ state: stateOf(data) });
//   }
// );

// export default router;
