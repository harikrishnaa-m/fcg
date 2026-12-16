import express, { Router } from "express";
import { supabaseAdmin } from "../config/supabase";
import { mux } from "../config/mux";
import { env } from "../config/env";
import { saveAsset } from "../services/media.service";

const router = Router();

router.post(
  "/mux",
  express.raw({ type: "application/json" }),
  async (req, res) => {
    if (!env.MUX_WEBHOOK_SECRET)
      return res.status(503).json({ message: "Webhook not configured" });

    let event: any;
    try {
      event = mux.webhooks.unwrap(
        req.body.toString("utf8"),
        req.headers as any,
        env.MUX_WEBHOOK_SECRET
      );
    } catch {
      return res.status(400).send("Invalid signature");
    }

    switch (event.type) {
      case "video.upload.asset_created":
        await supabaseAdmin
          .from("media_assets")
          .update({ mux_asset_id: event.data.asset_id, status: "processing" })
          .eq("mux_upload_id", event.data.id);
        break;
      case "video.asset.ready":
      case "video.asset.errored":
        await saveAsset(event.data.passthrough ?? null, event.data);
        break;
    }
    res.json({ received: true });
  }
);

export default router;
