import { Router, Response } from "express";
import { supabaseAdmin } from "../config/supabase";
import { uuidParam } from "../middleware/validate";
const router = Router();
router.param("id", uuidParam);

async function play(
  table: "videos" | "episodes",
  req: { params: { id: string } },
  res: Response
) {
  const q = table === "videos"
    ? supabaseAdmin.from("videos").select("id, media_asset_id").eq("id", req.params.id)
    : supabaseAdmin.from("episodes").select("id, media_asset_id, video_id").eq("id", req.params.id);
  q.eq("status", "published");

  const { data, error } = await q.maybeSingle();
  if (error) throw error;
  if (!data) return res.status(404).json({ message: "Not found" });

  const row = data as { id: string; media_asset_id: string | null; video_id?: string | null };
  const filmId = table === "videos" ? row.id : row.video_id;
  const { data: release } = await supabaseAdmin
    .from("film_releases")
    .select("cdn_master_url")
    .eq("film_id", filmId)
    .eq("status", "published")
    .maybeSingle();
  if (release?.cdn_master_url)
    return res.json({ url: release.cdn_master_url, expires_in: null });

  res.status(409).json({ message: "Published release is not available yet" });
}

router.get("/videos/:id/play", (req, res) => play("videos", req, res));
router.get("/episodes/:id/play", (req, res) => play("episodes", req, res));

export default router;
