// import { Router } from "express";
// import { supabaseAdmin } from "../config/supabase";
// import { requireAuth } from "../middleware/auth";
// import { uuidParam } from "../middleware/validate";
// import { pickLocale, presentCard } from "../services/cards.service";

// const router = Router();
// router.use(requireAuth);
// router.param("id", uuidParam);

// function presentLive(c: any, locale: string) {
//   const live = (l: string) =>
//     c.translations.find((t: any) => t.locale === l && t.published)?.published;
//   const content = live(locale) ?? live("en");
//   if (!content) return null;
//   const { video_id, created_at, updated_at, ...card } = presentCard(c);
//   return { ...card, locale: live(locale) ? locale : "en", ...content };
// }

// // all published cards for a film, in timeline order
// router.get("/videos/:id/cards", async (req, res) => {
//   const locale = pickLocale(req.query.locale);

//   const { data: video } = await supabaseAdmin
//     .from("videos")
//     .select("id")
//     .eq("id", req.params.id)
//     .eq("status", "published")
//     .maybeSingle();
//   if (!video) return res.status(404).json({ message: "Video not found" });

//   const { data: cards, error } = await supabaseAdmin
//     .from("cards")
//     .select("*, translations:card_translations(locale, published)")
//     .eq("video_id", video.id)
//     .order("appears_at_seconds");
//   if (error) throw error;

//   const items = (cards ?? [])
//     .map((c: any) => presentLive(c, locale))
//     .filter(Boolean) as any[];
//   const ids = items.map((i) => i.id);

//   const rels = ids.length
//     ? (
//         await supabaseAdmin
//           .from("card_relations")
//           .select("card_id, related_card_id")
//           .in("card_id", ids)
//       ).data ?? []
//     : [];

//   res.json(
//     items.map((i) => ({
//       ...i,
//       related_card_ids: rels
//         .filter(
//           (r: any) => r.card_id === i.id && ids.includes(r.related_card_id)
//         )
//         .map((r: any) => r.related_card_id),
//     }))
//   );
// });

// // one published card
// router.get("/cards/:id", async (req, res) => {
//   const locale = pickLocale(req.query.locale);

//   const { data: card } = await supabaseAdmin
//     .from("cards")
//     .select(
//       "*, translations:card_translations(locale, published), video:videos(status)"
//     )
//     .eq("id", req.params.id)
//     .maybeSingle();
//   if (!card || (card as any).video?.status !== "published")
//     return res.status(404).json({ message: "Card not found" });

//   const out = presentLive(card, locale);
//   if (!out) return res.status(404).json({ message: "Card not found" });
//   res.json(out);
// });

// export default router;
