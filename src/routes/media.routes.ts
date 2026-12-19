// import express, { Router } from "express";
// import { supabaseAdmin } from "../config/supabase";
// import { mux } from "../config/mux";
// import { requireAuth, requireAdmin } from "../middleware/auth";

// const router = Router();
// export const muxWebhookRouter = Router();

// async function saveAsset(mediaId: string | null, asset: any) {
//   const status =
//     asset.status === "ready"
//       ? "ready"
//       : asset.status === "errored"
//       ? "errored"
//       : "processing";
//   const patch = {
//     mux_asset_id: asset.id,
//     mux_playback_id: asset.playback_ids?.[0]?.id ?? null,
//     status,
//     duration_seconds: asset.duration ?? null,
//     error_message: asset.errors?.messages?.join("; ") ?? null,
//   };
//   const q = supabaseAdmin.from("media_assets").update(patch);
//   return mediaId ? q.eq("id", mediaId) : q.eq("mux_asset_id", asset.id);
// }

// /* Admin: start an upload */
// router.post(
//   "/admin/media/uploads",
//   requireAuth,
//   requireAdmin,
//   async (_req, res) => {
//     const { data: row, error } = await supabaseAdmin
//       .from("media_assets")
//       .insert({})
//       .select()
//       .single();
//     if (error) return res.status(500).json({ message: error.message });

//     try {
//       const upload = await mux.video.uploads.create({
//         cors_origin: "*", // set your admin panel's real origin in production
//         new_asset_settings: {
//           playback_policies: ["signed"],
//           passthrough: row.id,
//         },
//       });
//       await supabaseAdmin
//         .from("media_assets")
//         .update({ mux_upload_id: upload.id })
//         .eq("id", row.id);
//       res.status(201).json({ media_asset_id: row.id, upload_url: upload.url });
//     } catch (e: any) {
//       await supabaseAdmin
//         .from("media_assets")
//         .update({ status: "errored", error_message: e.message })
//         .eq("id", row.id);
//       res.status(502).json({ message: `Mux error: ${e.message}` });
//     }
//   }
// );

// /* Admin: check status (works without a public webhook, useful on localhost) */
// router.post(
//   "/admin/media/:id/sync",
//   requireAuth,
//   requireAdmin,
//   async (req, res) => {
//     const { data: row } = await supabaseAdmin
//       .from("media_assets")
//       .select("*")
//       .eq("id", req.params.id)
//       .maybeSingle();
//     if (!row) return res.status(404).json({ message: "Media not found" });

//     try {
//       let assetId = row.mux_asset_id;
//       if (!assetId && row.mux_upload_id) {
//         const up = await mux.video.uploads.retrieve(row.mux_upload_id);
//         assetId = up.asset_id ?? null;
//       }
//       if (!assetId)
//         return res.json({
//           status: row.status,
//           message: "Upload not finished yet",
//         });

//       const asset = await mux.video.assets.retrieve(assetId);
//       await saveAsset(row.id, asset);
//       res.json({
//         status: asset.status,
//         playback_id: asset.playback_ids?.[0]?.id ?? null,
//       });
//     } catch (e: any) {
//       res.status(502).json({ message: `Mux error: ${e.message}` });
//     }
//   }
// );

// /* Admin: view one media asset */
// router.get("/admin/media/:id", requireAuth, requireAdmin, async (req, res) => {
//   const { data } = await supabaseAdmin
//     .from("media_assets")
//     .select("*")
//     .eq("id", req.params.id)
//     .maybeSingle();
//   if (!data) return res.status(404).json({ message: "Media not found" });
//   res.json(data);
// });

// /* Mux webhook: needs the raw body to verify the signature */
// muxWebhookRouter.post(
//   "/mux",
//   express.raw({ type: "application/json" }),
//   async (req, res) => {
//     let event: any;
//     try {
//       event = mux.webhooks.unwrap(
//         req.body.toString("utf8"),
//         req.headers as any,
//         process.env.MUX_WEBHOOK_SECRET
//       );
//     } catch {
//       return res.status(400).send("Invalid signature");
//     }

//     switch (event.type) {
//       case "video.upload.asset_created":
//         await supabaseAdmin
//           .from("media_assets")
//           .update({ mux_asset_id: event.data.asset_id, status: "processing" })
//           .eq("mux_upload_id", event.data.id);
//         break;
//       case "video.asset.ready":
//       case "video.asset.errored":
//         await saveAsset(event.data.passthrough ?? null, event.data);
//         break;
//     }
//     res.json({ received: true });
//   }
// );

// export default router;
