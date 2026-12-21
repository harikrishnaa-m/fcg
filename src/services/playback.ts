// import { supabaseAdmin } from "../config/supabase";
// import { mux } from "../config/mux";
// import { env } from "../config/env";

// // export type PlaybackResult =
// //   | { ok: true; url: string; expires_in: number }
// //   | { ok: false; error: string; code: 404 | 409 };

// // export async function signedPlaybackUrl(
// //   mediaAssetId: string | null | undefined
// // ): Promise<PlaybackResult> {
// //   if (!mediaAssetId)
// //     return { ok: false, error: "No media attached", code: 404 };

// //   const { data: media } = await supabaseAdmin
// //     .from("media_assets")
// //     .select("status, mux_playback_id")
// //     .eq("id", mediaAssetId)
// //     .maybeSingle();

// //   if (!media || media.status !== "ready" || !media.mux_playback_id)
// //     return { ok: false, error: "Video is not ready yet", code: 409 };

// //   const token = await mux.jwt.signPlaybackId(media.mux_playback_id, {
// //     keyId: env.MUX_SIGNING_KEY!,
// //     keySecret: env.MUX_PRIVATE_KEY!,
// //     expiration: "2h",
// //     type: "video",
// //   });

// //   return {
// //     ok: true,
// //     url: `https://stream.mux.com/${media.mux_playback_id}.m3u8?token=${token}`,
// //     expires_in: 7200,
// //   };
// // }

// export type FrameResult =
//   | {
//       ok: true;
//       url: string;
//       time_seconds: number;
//       width: number;
//       expires_in: number;
//     }
//   | { ok: false; reason: string };

// /* a still image of the film at a given second, for the review screen */
// export async function signedFrameUrl(
//   mediaAssetId: string | null | undefined,
//   seconds: number,
//   width = 960
// ): Promise<FrameResult> {
//   if (!mediaAssetId)
//     return { ok: false, reason: "This film has no video attached yet" };

//   const { data: media } = await supabaseAdmin
//     .from("media_assets")
//     .select("status, mux_playback_id")
//     .eq("id", mediaAssetId)
//     .maybeSingle();
//   if (!media || media.status !== "ready" || !media.mux_playback_id)
//     return { ok: false, reason: "The film video is not ready yet" };

//   // for signed playback IDs the image options go inside the token, not in the URL
//   const token = await mux.jwt.signPlaybackId(media.mux_playback_id, {
//     keyId: env.MUX_SIGNING_KEY,
//     keySecret: env.MUX_PRIVATE_KEY,
//     expiration: "1h",
//     type: "thumbnail",
//     params: { time: seconds, width },
//   });

//   return {
//     ok: true,
//     url: `https://image.mux.com/${media.mux_playback_id}/thumbnail.jpg?token=${token}`,
//     time_seconds: seconds,
//     width,
//     expires_in: 3600,
//   };
// }

import { supabaseAdmin } from "../config/supabase";
import { mux } from "../config/mux";
import { env } from "../config/env";

/* ---------- playback: signed stream URL for viewers ---------- */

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
  if (!env.MUX_SIGNING_KEY || !env.MUX_PRIVATE_KEY)
    return { ok: false, error: "Legacy Mux playback is not configured", code: 409 };

  const token = await mux.jwt.signPlaybackId(media.mux_playback_id, {
    keyId: env.MUX_SIGNING_KEY,
    keySecret: env.MUX_PRIVATE_KEY,
    expiration: "2h",
    type: "video",
  });

  return {
    ok: true,
    url: `https://stream.mux.com/${media.mux_playback_id}.m3u8?token=${token}`,
    expires_in: 7200,
  };
}

/* ---------- review screen: a still frame of the film ---------- */

export type FrameResult =
  | {
      ok: true;
      url: string;
      time_seconds: number;
      width: number;
      expires_in: number;
    }
  | { ok: false; reason: string };

export async function signedFrameUrl(
  mediaAssetId: string | null | undefined,
  seconds: number,
  width = 960
): Promise<FrameResult> {
  if (!mediaAssetId)
    return { ok: false, reason: "This film has no video attached yet" };

  const { data: media } = await supabaseAdmin
    .from("media_assets")
    .select("status, mux_playback_id")
    .eq("id", mediaAssetId)
    .maybeSingle();
  if (!media || media.status !== "ready" || !media.mux_playback_id)
    return { ok: false, reason: "The film video is not ready yet" };

  // for signed playback IDs the image options go inside the token, not in the URL
  const token = await mux.jwt.signPlaybackId(media.mux_playback_id, {
    keyId: env.MUX_SIGNING_KEY,
    keySecret: env.MUX_PRIVATE_KEY,
    expiration: "1h",
    type: "thumbnail",
    params: { time: String(seconds), width: String(width) },
  });

  return {
    ok: true,
    url: `https://image.mux.com/${media.mux_playback_id}/thumbnail.jpg?token=${token}`,
    time_seconds: seconds,
    width,
    expires_in: 3600,
  };
}
