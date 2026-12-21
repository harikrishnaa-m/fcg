import { Router } from "express";
import { z } from "zod";
import { supabaseAdmin } from "../../config/supabase";
import { presignedUploadUrl } from "../../config/spaces";
import { AuthRequest, requirePermission } from "../../middleware/auth";

const router = Router();
router.use(requirePermission("film:write"));
const uuid = z.string().uuid();
const source = z.object({
  film_id: uuid,
  filename: z.string().trim().min(1).max(255),
  content_type: z.string().trim().min(1).max(120),
});

router.post("/films/:filmId/sources/video", async (req: AuthRequest, res) => {
  const body = source.omit({ film_id: true }).safeParse({
    ...req.body,
  });
  if (!body.success) return res.status(400).json(body.error.flatten());
  const filmId = uuid.safeParse(req.params.filmId);
  if (!filmId.success) return res.status(400).json({ message: "Invalid film id" });
  const key = `sources/${filmId.data}/video/${crypto.randomUUID()}-${body.data.filename}`;
  const { data, error } = await supabaseAdmin
    .from("media_assets")
    .insert({
      source_kind: "video",
      provider: "spaces",
      source_object_key: key,
      original_filename: body.data.filename,
      content_type: body.data.content_type,
      status: "processing",
    })
    .select("id,source_object_key")
    .single();
  if (error) return res.status(400).json({ message: error.message });
  res.status(201).json({
    media_asset_id: data.id,
    object_key: data.source_object_key,
    upload_url: await presignedUploadUrl(key, body.data.content_type),
  });
});

router.post("/films/:filmId/sources/audio", async (req: AuthRequest, res) => {
  const body = z
    .object({
      filename: z.string().trim().min(1).max(255),
      content_type: z.string().trim().min(1).max(120),
      language: z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]+){0,1}$/),
      label: z.string().trim().min(1).max(120),
      is_default: z.boolean().default(false),
    })
    .safeParse(req.body);
  const filmId = uuid.safeParse(req.params.filmId);
  if (!body.success || !filmId.success)
    return res.status(400).json(body.success ? { message: "Invalid film id" } : body.error.flatten());
  const key = `sources/${filmId.data}/audio/${crypto.randomUUID()}-${body.data.filename}`;
  const { data: media, error: mediaError } = await supabaseAdmin
    .from("media_assets")
    .insert({
      source_kind: "audio",
      provider: "spaces",
      source_object_key: key,
      original_filename: body.data.filename,
      content_type: body.data.content_type,
      status: "processing",
    })
    .select("id,source_object_key")
    .single();
  if (mediaError) return res.status(400).json({ message: mediaError.message });
  const { data: track, error } = await supabaseAdmin
    .from("audio_tracks")
    .insert({
      film_id: filmId.data,
      media_asset_id: media.id,
      language: body.data.language,
      label: body.data.label,
      is_default: body.data.is_default,
    })
    .select()
    .single();
  if (error) return res.status(400).json({ message: error.message });
  res.status(201).json({
    track,
    upload_url: await presignedUploadUrl(key, body.data.content_type),
  });
});

router.post("/films/:filmId/encode", async (req: AuthRequest, res) => {
  const filmId = uuid.safeParse(req.params.filmId);
  if (!filmId.success) return res.status(400).json({ message: "Invalid film id" });
  const { data: video } = await supabaseAdmin
    .from("media_assets")
    .select("id,source_object_key")
    .eq("source_kind", "video")
    .eq("id", req.body.source_video_id)
    .like("source_object_key", `sources/${filmId.data}/video/%`)
    .maybeSingle();
  if (!video?.source_object_key)
    return res.status(400).json({ message: "A source video is required" });
  const { data, error } = await supabaseAdmin
    .from("encoding_jobs")
    .insert({ film_id: filmId.data, source_video_id: video.id })
    .select()
    .single();
  if (error) return res.status(400).json({ message: error.message });
  res.status(202).json(data);
});

router.get("/films/:filmId/encode", async (req, res) => {
  const { data, error } = await supabaseAdmin
    .from("encoding_jobs")
    .select("*,film_releases(*)")
    .eq("film_id", req.params.filmId)
    .order("created_at", { ascending: false });
  if (error) return res.status(400).json({ message: error.message });
  res.json(data ?? []);
});

router.get("/films/:filmId/releases", async (req, res) => {
  const { data, error } = await supabaseAdmin
    .from("film_releases")
    .select("*")
    .eq("film_id", req.params.filmId)
    .order("version", { ascending: false });
  if (error) return res.status(400).json({ message: error.message });
  res.json(data ?? []);
});

router.post("/films/:filmId/releases/:releaseId/publish", async (req, res) => {
  const { data: release } = await supabaseAdmin
    .from("film_releases")
    .select("id,status,master_object_key,cdn_master_url")
    .eq("id", req.params.releaseId)
    .eq("film_id", req.params.filmId)
    .maybeSingle();
  if (!release) return res.status(404).json({ message: "Release not found" });
  if (release.status !== "draft" || !release.master_object_key || !release.cdn_master_url)
    return res.status(409).json({ message: "Release is not encoded and valid" });
  await supabaseAdmin.from("film_releases").update({ status: "draft" }).eq("film_id", req.params.filmId).eq("status", "published");
  const { data, error } = await supabaseAdmin
    .from("film_releases")
    .update({ status: "published", published_at: new Date().toISOString() })
    .eq("id", release.id)
    .select()
    .single();
  if (error) return res.status(400).json({ message: error.message });
  res.json(data);
});

export default router;
