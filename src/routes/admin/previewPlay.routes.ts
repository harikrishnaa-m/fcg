import { Router } from "express";
import { z } from "zod";
import { supabaseAdmin } from "../../config/supabase";
import { requirePermission } from "../../middleware/auth";
import { uuidParam } from "../../middleware/validate";
import { presignedDownloadUrl } from "../../config/spaces";

const router = Router();
router.param("videoId", uuidParam);

// the uploaded source video, before any encoding or release
router.get(
  "/preview/videos/:videoId/source",
  requirePermission("film:write", "placement:edit"),
  async (req, res) => {
    const { data, error } = await supabaseAdmin
      .from("media_assets")
      .select("id,source_object_key,content_type,original_filename")
      .eq("source_kind", "video")
      .like("source_object_key", `sources/${req.params.videoId}/video/%`)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    if (!data?.source_object_key)
      return res.status(409).json({ message: "No source video uploaded yet." });

    res.json({
      url: await presignedDownloadUrl(data.source_object_key),
      expires_in: 3600,
      media_asset_id: data.id,
      content_type: data.content_type,
      filename: data.original_filename,
    });
  }
);
export default router;
