import { supabaseAdmin } from "../config/supabase";
import { mux } from "../config/mux";

export async function saveAsset(mediaId: string | null, asset: any) {
  const status =
    asset.status === "ready"
      ? "ready"
      : asset.status === "errored"
      ? "errored"
      : "processing";
  const patch = {
    mux_asset_id: asset.id,
    mux_playback_id: asset.playback_ids?.[0]?.id ?? null,
    status,
    duration_seconds: asset.duration ?? null,
    error_message: asset.errors?.messages?.join("; ") ?? null,
  };
  const base = supabaseAdmin.from("media_assets").update(patch);
  const { error } = await (mediaId
    ? base.eq("id", mediaId)
    : base.eq("mux_asset_id", asset.id));
  if (error) throw error;
}

// Removes the Mux asset too, so you stop paying for storage
export async function deleteMediaAsset(mediaId: string | null | undefined) {
  if (!mediaId) return;
  const { data } = await supabaseAdmin
    .from("media_assets")
    .select("mux_asset_id")
    .eq("id", mediaId)
    .maybeSingle();
  try {
    if (data?.mux_asset_id) await mux.video.assets.delete(data.mux_asset_id);
  } catch (e) {
    console.error("Mux asset delete failed:", e);
  }
  await supabaseAdmin.from("media_assets").delete().eq("id", mediaId);
}
