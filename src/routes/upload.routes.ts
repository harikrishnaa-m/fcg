// import { Router } from "express";
// import { z } from "zod";
// import { randomUUID } from "crypto";
// import { supabaseAdmin } from "../config/supabase";
// import { requireAuth, requireAdmin } from "../middleware/auth";

// const router = Router();

// router.post("/uploads/sign", requireAuth, requireAdmin, async (req, res) => {
//   const parsed = z
//     .object({
//       bucket: z.enum(["thumbnails", "videos"]),
//       filename: z.string().min(1),
//     })
//     .safeParse(req.body);
//   if (!parsed.success) return res.status(400).json(parsed.error.flatten());

//   const { bucket, filename } = parsed.data;
//   const ext = filename.includes(".") ? filename.split(".").pop() : "bin";
//   const path = `${randomUUID()}.${ext}`;

//   const { data, error } = await supabaseAdmin.storage
//     .from(bucket)
//     .createSignedUploadUrl(path);
//   if (error) return res.status(400).json({ message: error.message });

//   const publicUrl =
//     bucket === "thumbnails"
//       ? supabaseAdmin.storage.from("thumbnails").getPublicUrl(path).data
//           .publicUrl
//       : null;

//   res.json({ bucket, path: data.path, signedUrl: data.signedUrl, publicUrl });
// });

// export default router;
