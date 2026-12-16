import { Router } from "express";
import { supabaseAdmin } from "../../config/supabase";
import { mux } from "../../config/mux";
import { uuidParam } from "../../middleware/validate";
import { saveAsset } from "../../services/media.service";

const router = Router();
router.param("id", uuidParam);

router.post("/uploads", async (_req, res) => {
  const { data: row, error } = await supabaseAdmin
    .from("media_assets")
    .insert({})
    .select()
    .single();
  if (error) throw error;

  try {
    const upload = await mux.video.uploads.create({
      cors_origin: "*", // set your admin panel's real origin in production
      new_asset_settings: {
        playback_policies: ["signed"],
        passthrough: row.id,
      },
    });
    await supabaseAdmin
      .from("media_assets")
      .update({ mux_upload_id: upload.id })
      .eq("id", row.id);
    res.status(201).json({ media_asset_id: row.id, upload_url: upload.url });
  } catch (e: any) {
    await supabaseAdmin
      .from("media_assets")
      .update({ status: "errored", error_message: e.message })
      .eq("id", row.id);
    res.status(502).json({ message: `Mux error: ${e.message}` });
  }
});

router.post("/:id/sync", async (req, res) => {
  const { data: row } = await supabaseAdmin
    .from("media_assets")
    .select("*")
    .eq("id", req.params.id)
    .maybeSingle();
  if (!row) return res.status(404).json({ message: "Media not found" });

  try {
    let assetId = row.mux_asset_id;
    if (!assetId && row.mux_upload_id) {
      const up = await mux.video.uploads.retrieve(row.mux_upload_id);
      assetId = up.asset_id ?? null;
    }
    if (!assetId)
      return res.json({
        status: row.status,
        message: "Upload not finished yet",
      });

    const asset = await mux.video.assets.retrieve(assetId);
    await saveAsset(row.id, asset);
    res.json({
      status: asset.status,
      playback_id: asset.playback_ids?.[0]?.id ?? null,
    });
  } catch (e: any) {
    res.status(502).json({ message: `Mux error: ${e.message}` });
  }
});

router.get("/:id", async (req, res) => {
  const { data } = await supabaseAdmin
    .from("media_assets")
    .select("*")
    .eq("id", req.params.id)
    .maybeSingle();
  if (!data) return res.status(404).json({ message: "Media not found" });
  res.json(data);
});

export default router;
