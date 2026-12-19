// import { Router } from "express";
// import { z } from "zod";
// import { supabaseAdmin } from "../config/supabase";
// import { requireAuth, requireAdmin, AuthRequest } from "../middleware/auth";
// import { signedPlaybackUrl } from "../services/playback";

// const router = Router();
// const isAdmin = (req: AuthRequest) => req.user?.role === "admin";
// const status = z.enum(["draft", "published"]);

// /* ---------- READ (any logged-in user) ---------- */

// router.get("/categories", requireAuth, async (_req, res) => {
//   const { data, error } = await supabaseAdmin
//     .from("categories")
//     .select("*")
//     .order("name");
//   if (error) return res.status(500).json({ message: error.message });
//   res.json(data);
// });

// router.get("/videos", requireAuth, async (req: AuthRequest, res) => {
//   const page = Math.max(Number(req.query.page) || 1, 1);
//   const limit = Math.min(Number(req.query.limit) || 20, 50);
//   const from = (page - 1) * limit;
//   const categoryId = req.query.category_id as string | undefined;
//   const search = req.query.search as string | undefined;

//   let q = supabaseAdmin
//     .from("videos")
//     .select(categoryId ? "*, video_categories!inner(category_id)" : "*", {
//       count: "exact",
//     })
//     .order("created_at", { ascending: false })
//     .range(from, from + limit - 1);

//   if (!isAdmin(req)) q = q.eq("status", "published");
//   if (categoryId) q = q.eq("video_categories.category_id", categoryId);
//   if (search) q = q.ilike("title", `%${search}%`);

//   const { data, error, count } = await q;
//   if (error) return res.status(500).json({ message: error.message });
//   res.json({ page, limit, total: count, items: data });
// });

// router.get("/videos/:id", requireAuth, async (req: AuthRequest, res) => {
//   let q = supabaseAdmin
//     .from("videos")
//     .select("*, categories:video_categories(category:categories(id,name,slug))")
//     .eq("id", req.params.id);
//   if (!isAdmin(req)) q = q.eq("status", "published");
//   const { data, error } = await q.maybeSingle();
//   if (error) return res.status(500).json({ message: error.message });
//   if (!data) return res.status(404).json({ message: "Video not found" });
//   res.json(data);
// });

// router.get("/series", requireAuth, async (req: AuthRequest, res) => {
//   let q = supabaseAdmin
//     .from("series")
//     .select("*")
//     .order("created_at", { ascending: false });
//   if (!isAdmin(req)) q = q.eq("status", "published");
//   const { data, error } = await q;
//   if (error) return res.status(500).json({ message: error.message });
//   res.json(data);
// });

// router.get("/series/:id", requireAuth, async (req: AuthRequest, res) => {
//   const { data, error } = await supabaseAdmin
//     .from("series")
//     .select(
//       "*, categories:series_categories(category:categories(id,name,slug)), seasons(*, episodes(*))"
//     )
//     .eq("id", req.params.id)
//     .maybeSingle();
//   if (error) return res.status(500).json({ message: error.message });
//   if (!data || (!isAdmin(req) && data.status !== "published"))
//     return res.status(404).json({ message: "Series not found" });

//   if (!isAdmin(req)) {
//     data.seasons = (data.seasons ?? []).map((s: any) => ({
//       ...s,
//       episodes: (s.episodes ?? []).filter((e: any) => e.status === "published"),
//     }));
//   }
//   data.seasons?.sort((a: any, b: any) => a.season_number - b.season_number);
//   data.seasons?.forEach((s: any) =>
//     s.episodes?.sort((a: any, b: any) => a.episode_number - b.episode_number)
//   );
//   res.json(data);
// });

// // router.get("/episodes/:id", requireAuth, async (req: AuthRequest, res) => {
// //   let q = supabaseAdmin.from("episodes").select("*").eq("id", req.params.id);
// //   if (!isAdmin(req)) q = q.eq("status", "published");
// //   const { data, error } = await q.maybeSingle();
// //   if (error) return res.status(500).json({ message: error.message });
// //   if (!data) return res.status(404).json({ message: "Episode not found" });
// //   res.json(data);
// // });

// /* ---------- WRITE (admin only), generated per table ---------- */

// type Join = { table: string; fk: string };

// function adminCrud(
//   path: string,
//   table: string,
//   schema: z.ZodObject<any>,
//   join?: Join
// ) {
//   const withCats = join
//     ? schema.extend({ category_ids: z.array(z.string().uuid()).optional() })
//     : schema;

//   const setCategories = async (id: string, ids: string[]) => {
//     await supabaseAdmin.from(join!.table).delete().eq(join!.fk, id);
//     if (ids.length) {
//       const rows = ids.map((category_id) => ({ [join!.fk]: id, category_id }));
//       const { error } = await supabaseAdmin.from(join!.table).insert(rows);
//       if (error) throw error;
//     }
//   };

//   router.post(path, requireAuth, requireAdmin, async (req, res) => {
//     const parsed = withCats.safeParse(req.body);
//     if (!parsed.success) return res.status(400).json(parsed.error.flatten());
//     const { category_ids, ...fields } = parsed.data as any;

//     const { data, error } = await supabaseAdmin
//       .from(table)
//       .insert(fields)
//       .select()
//       .single();
//     if (error) return res.status(400).json({ message: error.message });
//     if (join && category_ids) await setCategories(data.id, category_ids);
//     res.status(201).json(data);
//   });

//   router.patch(`${path}/:id`, requireAuth, requireAdmin, async (req, res) => {
//     const parsed = withCats.partial().safeParse(req.body);
//     if (!parsed.success) return res.status(400).json(parsed.error.flatten());
//     const { category_ids, ...fields } = parsed.data as any;

//     let row: any = null;
//     if (Object.keys(fields).length) {
//       const { data, error } = await supabaseAdmin
//         .from(table)
//         .update(fields)
//         .eq("id", req.params.id)
//         .select()
//         .maybeSingle();
//       if (error) return res.status(400).json({ message: error.message });
//       row = data;
//     } else {
//       const { data } = await supabaseAdmin
//         .from(table)
//         .select()
//         .eq("id", req.params.id)
//         .maybeSingle();
//       row = data;
//     }
//     if (!row) return res.status(404).json({ message: "Not found" });
//     if (join && category_ids) await setCategories(row.id, category_ids);
//     res.json(row);
//   });

//   router.delete(`${path}/:id`, requireAuth, requireAdmin, async (req, res) => {
//     const { error } = await supabaseAdmin
//       .from(table)
//       .delete()
//       .eq("id", req.params.id);
//     if (error) return res.status(400).json({ message: error.message });
//     res.status(204).send();
//   });
// }

// // router.get("/videos/:id/play", requireAuth, async (req: AuthRequest, res) => {
// //   let q = supabaseAdmin
// //     .from("videos")
// //     .select("id, video_path, video_url")
// //     .eq("id", req.params.id);
// //   if (!isAdmin(req)) q = q.eq("status", "published");
// //   const { data, error } = await q.maybeSingle();
// //   if (error) return res.status(500).json({ message: error.message });
// //   if (!data) return res.status(404).json({ message: "Video not found" });

// //   if (data.video_path) {
// //     const { data: signed, error: e } = await supabaseAdmin.storage
// //       .from("videos")
// //       .createSignedUrl(data.video_path, 60 * 60); // valid 1 hour
// //     if (e) return res.status(500).json({ message: e.message });
// //     return res.json({ url: signed.signedUrl, expires_in: 3600 });
// //   }
// //   if (data.video_url) return res.json({ url: data.video_url });
// //   res.status(404).json({ message: "No media attached" });
// // });

// router.get("/videos/:id/play", requireAuth, async (req: AuthRequest, res) => {
//   let q = supabaseAdmin
//     .from("videos")
//     .select("id, media_asset_id")
//     .eq("id", req.params.id);
//   if (!isAdmin(req)) q = q.eq("status", "published");
//   const { data } = await q.maybeSingle();
//   if (!data) return res.status(404).json({ message: "Video not found" });

//   // Step 4 of the roadmap (subscription check) goes here

//   const out = await signedPlaybackUrl(data.media_asset_id);
//   if (!out.ok) return res.status(out.code).json({ message: out.error });
//   res.json({ url: out.url, expires_in: out.expires_in });
// });

// router.get("/episodes/:id/play", requireAuth, async (req: AuthRequest, res) => {
//   let q = supabaseAdmin
//     .from("episodes")
//     .select("id, media_asset_id")
//     .eq("id", req.params.id);
//   if (!isAdmin(req)) q = q.eq("status", "published");
//   const { data } = await q.maybeSingle();
//   if (!data) return res.status(404).json({ message: "Episode not found" });

//   const out = await signedPlaybackUrl(data.media_asset_id);
//   if (!out.ok) return res.status(out.code).json({ message: out.error });
//   res.json({ url: out.url, expires_in: out.expires_in });
// });

// const media = {
//   description: z.string().optional(),
//   thumbnail_url: z.string().url().optional(),
//   video_url: z.string().url().optional(),
//   video_path: z.string().optional(),
//   duration_seconds: z.number().int().positive().optional(),
//   media_asset_id: z.string().uuid().optional(),
// };

// adminCrud(
//   "/categories",
//   "categories",
//   z.object({ name: z.string().min(1), slug: z.string().min(1) })
// );

// adminCrud(
//   "/videos",
//   "videos",
//   z.object({
//     title: z.string().min(1),
//     slug: z.string().min(1),
//     ...media,
//     release_year: z.number().int().optional(),
//     maturity_rating: z.string().optional(),
//     status: status.default("draft"),
//   }),
//   { table: "video_categories", fk: "video_id" }
// );

// adminCrud(
//   "/series",
//   "series",
//   z.object({
//     title: z.string().min(1),
//     slug: z.string().min(1),
//     description: z.string().optional(),
//     poster_url: z.string().url().optional(),
//     banner_url: z.string().url().optional(),
//     release_year: z.number().int().optional(),
//     maturity_rating: z.string().optional(),
//     status: status.default("draft"),
//   }),
//   { table: "series_categories", fk: "series_id" }
// );

// adminCrud(
//   "/seasons",
//   "seasons",
//   z.object({
//     series_id: z.string().uuid(),
//     season_number: z.number().int().positive(),
//     title: z.string().optional(),
//   })
// );

// adminCrud(
//   "/episodes",
//   "episodes",
//   z.object({
//     season_id: z.string().uuid(),
//     episode_number: z.number().int().positive(),
//     title: z.string().min(1),
//     ...media,
//     status: status.default("draft"),
//   })
// );

// export default router;
