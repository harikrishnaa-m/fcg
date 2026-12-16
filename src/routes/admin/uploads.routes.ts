import { Router } from "express";
import { z } from "zod";
import { randomUUID } from "crypto";
import { supabaseAdmin } from "../../config/supabase";

const router = Router();

router.post("/thumbnail", async (req, res) => {
  const parsed = z
    .object({
      ext: z.enum(["jpg", "jpeg", "png", "webp"]),
    })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json(parsed.error.flatten());

  const path = `${randomUUID()}.${parsed.data.ext}`;
  const { data, error } = await supabaseAdmin.storage
    .from("thumbnails")
    .createSignedUploadUrl(path);
  if (error) return res.status(400).json({ message: error.message });

  const publicUrl = supabaseAdmin.storage.from("thumbnails").getPublicUrl(path)
    .data.publicUrl;
  res.json({ path: data.path, signedUrl: data.signedUrl, publicUrl });
});

export default router;
