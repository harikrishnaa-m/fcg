import { Router, Response } from "express";
import { supabaseAdmin } from "../config/supabase";
import { requireAuth, AuthRequest } from "../middleware/auth";
import { uuidParam } from "../middleware/validate";
import { signedPlaybackUrl } from "../services/playback";
import { canWatch } from "../services/entitlement";
import { isStaff } from "../services/permissions";
const router = Router();
router.use(requireAuth);
router.param("id", uuidParam);

async function play(
  table: "videos" | "episodes",
  req: AuthRequest,
  res: Response
) {
  const user = req.user!;
  let q = supabaseAdmin
    .from(table)
    .select("id, media_asset_id")
    .eq("id", req.params.id);
  // if (user.role !== "admin") q = q.eq("status", "published");
  if (!isStaff(user.roles)) q = q.eq("status", "published");

  const { data, error } = await q.maybeSingle();
  if (error) throw error;
  if (!data) return res.status(404).json({ message: "Not found" });

  // if (!(await canWatch(user.id, user.role)))
  if (!(await canWatch(user.id, user.roles)))
    return res.status(403).json({ message: "Subscription required" });

  const out = await signedPlaybackUrl(data.media_asset_id);
  if (!out.ok) return res.status(out.code).json({ message: out.error });
  res.json({ url: out.url, expires_in: out.expires_in });
}

router.get("/videos/:id/play", (req, res) => play("videos", req, res));
router.get("/episodes/:id/play", (req, res) => play("episodes", req, res));

export default router;
