import { Router } from "express";
import { supabaseAdmin } from "../config/supabase";
import { requireAuth } from "../middleware/auth";
import { uuidParam } from "../middleware/validate";
import { paging } from "../utils/paging";

const router = Router();
router.use(requireAuth);
router.param("id", uuidParam);

const VIDEO =
  "id,title,slug,description,thumbnail_url,release_year,maturity_rating,created_at";
const SERIES =
  "id,title,slug,description,poster_url,banner_url,release_year,maturity_rating,created_at";
const EPISODE =
  "id,episode_number,title,description,thumbnail_url,duration_seconds,status";
const VIDEO_CATS =
  "categories:video_categories(category:categories(id,name,slug))";
const SERIES_CATS =
  "categories:series_categories(category:categories(id,name,slug))";

router.get("/categories", async (_req, res) => {
  const { data, error } = await supabaseAdmin
    .from("categories")
    .select("id,name,slug")
    .order("name");
  if (error) throw error;
  res.json(data);
});

router.get("/videos", async (req, res) => {
  const { page, limit, from } = paging(req.query);
  const categoryId =
    typeof req.query.category_id === "string"
      ? req.query.category_id
      : undefined;
  const search =
    typeof req.query.search === "string"
      ? req.query.search.slice(0, 100)
      : undefined;

  let q = supabaseAdmin
    .from("videos")
    .select(
      categoryId ? `${VIDEO}, video_categories!inner(category_id)` : VIDEO,
      { count: "exact" }
    )
    .eq("status", "published")
    .order("created_at", { ascending: false })
    .range(from, from + limit - 1);
  if (categoryId) q = q.eq("video_categories.category_id", categoryId);
  if (search) q = q.ilike("title", `%${search}%`);

  const { data, error, count } = await q;
  if (error) throw error;
  res.json({ page, limit, total: count, items: data });
});

router.get("/videos/:id", async (req, res) => {
  const { data, error } = await supabaseAdmin
    .from("videos")
    .select(`${VIDEO}, ${VIDEO_CATS}`)
    .eq("id", req.params.id)
    .eq("status", "published")
    .maybeSingle();
  if (error) throw error;
  if (!data) return res.status(404).json({ message: "Video not found" });
  res.json(data);
});

router.get("/series", async (_req, res) => {
  const { data, error } = await supabaseAdmin
    .from("series")
    .select(SERIES)
    .eq("status", "published")
    .order("created_at", { ascending: false });
  if (error) throw error;
  res.json(data);
});

router.get("/series/:id", async (req, res) => {
  const { data, error } = await supabaseAdmin
    .from("series")
    .select(
      `${SERIES}, ${SERIES_CATS}, seasons(id,season_number,title, episodes(${EPISODE}))`
    )
    .eq("id", req.params.id)
    .eq("status", "published")
    .maybeSingle();
  if (error) throw error;
  if (!data) return res.status(404).json({ message: "Series not found" });

  const seasons = (data.seasons ?? [])
    .map((s: any) => ({
      ...s,
      episodes: (s.episodes ?? [])
        .filter((e: any) => e.status === "published")
        .map(({ status: _status, ...e }: any) => e)
        .sort((a: any, b: any) => a.episode_number - b.episode_number),
    }))
    .sort((a: any, b: any) => a.season_number - b.season_number);

  res.json({ ...data, seasons });
});

export default router;
