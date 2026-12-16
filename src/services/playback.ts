import { supabaseAdmin } from "../config/supabase";
import { mux } from "../config/mux";
import { env } from "../config/env";

export type PlaybackResult =
  | { ok: true; url: string; expires_in: number }
  | { ok: false; error: string; code: 404 | 409 };

export async function signedPlaybackUrl(
  mediaAssetId: string | null | undefined
): Promise<PlaybackResult> {
  if (!mediaAssetId)
    return { ok: false, error: "No media attached", code: 404 };

  const { data: media } = await supabaseAdmin
    .from("media_assets")
    .select("status, mux_playback_id")
    .eq("id", mediaAssetId)
    .maybeSingle();

  if (!media || media.status !== "ready" || !media.mux_playback_id)
    return { ok: false, error: "Video is not ready yet", code: 409 };

  const token = await mux.jwt.signPlaybackId(media.mux_playback_id, {
    keyId: env.MUX_SIGNING_KEY!,
    keySecret: env.MUX_PRIVATE_KEY!,
    expiration: "2h",
    type: "video",
  });

  return {
    ok: true,
    url: `https://stream.mux.com/${media.mux_playback_id}.m3u8?token=${token}`,
    expires_in: 7200,
  };
}
