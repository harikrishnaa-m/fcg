import { execFile } from "node:child_process";
import { createWriteStream } from "node:fs";
import { promises as fs } from "node:fs";
import { join, relative } from "node:path";
import { promisify } from "node:util";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { S3Client } from "@aws-sdk/client-s3";
import { supabaseAdmin } from "../config/supabase";
import { getObjectCommand, objectUrl, putObjectCommand, spacesClient } from "../config/spaces";
import { spacesConfig } from "../config/env";

const execFileAsync = promisify(execFile);
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type Track = { language: string; label: string; media_assets: { source_object_key: string } | null };

async function download(client: S3Client, key: string, destination: string) {
  const result = await client.send(getObjectCommand(key));
  if (!result.Body) throw new Error(`Spaces object is empty: ${key}`);
  const body = result.Body instanceof Readable
    ? result.Body
    : Readable.from(result.Body as AsyncIterable<Uint8Array>);
  await pipeline(body, createWriteStream(destination));
}

function mimeType(file: string): string {
  if (file.endsWith(".m3u8")) return "application/vnd.apple.mpegurl";
  if (file.endsWith(".m4s")) return file.startsWith("audio/") || file.startsWith("audio\\")
    ? "audio/iso.segment" : "video/iso.segment";
  if (file.endsWith(".mp4")) return file.startsWith("audio/") || file.startsWith("audio\\")
    ? "audio/mp4" : "video/mp4";
  return "application/octet-stream";
}

async function uploadDirectory(client: S3Client, directory: string, prefix: string) {
  const config = spacesConfig();
  const files: string[] = [];
  async function walk(folder: string): Promise<void> {
    for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) await walk(path);
      else files.push(path);
    }
  }
  await walk(directory);
  for (const file of files) {
    const key = `${prefix}/${relative(directory, file).replace(/\\/g, "/")}`;
    await client.send(putObjectCommand(key, await fs.readFile(file), mimeType(relative(directory, file))));
  }
  return { bucket: config.bucket, count: files.length };
}

async function exportMetadata(client: S3Client, filmId: string, prefix: string) {
  const [scenes, shots, placements, items, subtitles] = await Promise.all([
    supabaseAdmin.from("scenes").select("*").eq("video_id", filmId).order("start_ms"),
    supabaseAdmin.from("shots").select("*").eq("video_id", filmId).order("start_ms"),
    supabaseAdmin.from("placements").select("*").eq("video_id", filmId).eq("broken", false).order("start_ms"),
    supabaseAdmin.from("content_items").select("*").eq("video_id", filmId),
    supabaseAdmin.from("subtitle_tracks").select("locale,published_vtt,published_at").eq("video_id", filmId).not("published_vtt", "is", null),
  ]);
  const itemIds = (items.data ?? []).map((row) => row.id as string);
  const translations = itemIds.length
    ? await supabaseAdmin.from("content_translations").select("*,content_versions!live_version_id(*)")
      .eq("status", "live").in("item_id", itemIds)
    : { data: [], error: null };
  for (const result of [scenes, shots, placements, items, translations, subtitles])
    if (result.error) throw result.error;
  const liveItemIds = new Set((translations.data ?? []).map((row) => row.item_id as string));
  const timeline = {
    schema: 1,
    film_id: filmId,
    fps: 24,
    scenes: scenes.data ?? [],
    shots: shots.data ?? [],
    placements: placements.data ?? [],
  };
  await client.send(
    putObjectCommand(
      `${prefix}/timeline.json`,
      Buffer.from(JSON.stringify(timeline)),
      "application/json"
    )
  );

  const cardsByLocale = new Map<string, Record<string, unknown>>();
  for (const translation of translations.data ?? []) {
    const rawVersion = translation.content_versions;
    const version = Array.isArray(rawVersion) ? rawVersion[0] : rawVersion;
    if (!version?.data) continue;
    const locale = translation.locale as string;
    const cards = cardsByLocale.get(locale) ?? {};
    cards[translation.item_id as string] = version.data as unknown;
    cardsByLocale.set(locale, cards);
  }
  for (const [locale, cards] of cardsByLocale) {
    await client.send(
      putObjectCommand(
        `${prefix}/cards.${locale}.json`,
        Buffer.from(JSON.stringify(cards)),
        "application/json"
      )
    );
  }

  for (const track of subtitles.data ?? []) {
    await client.send(
      putObjectCommand(
        `${prefix}/subtitles/${track.locale}.vtt`,
        Buffer.from(track.published_vtt as string),
        "text/vtt; charset=utf-8"
      )
    );
  }

  const metadata = {
    film_id: filmId,
    cards: (items.data ?? []).filter((row) => liveItemIds.has(row.id)),
    translations: translations.data ?? [],
    subtitles: (subtitles.data ?? []).map(({ published_vtt: _vtt, ...track }) => track),
  };
  await client.send(
    putObjectCommand(
      `${prefix}/metadata.json`,
      Buffer.from(JSON.stringify(metadata)),
      "application/json"
    )
  );
}

export async function processEncodingJob(jobId: string): Promise<void> {
  const { data: job, error } = await supabaseAdmin.from("encoding_jobs")
    .select("id,film_id,source_video_id").eq("id", jobId).maybeSingle();
  if (error || !job) throw error ?? new Error("Encoding job not found");
  const { data: video } = await supabaseAdmin.from("media_assets")
    .select("source_object_key").eq("id", job.source_video_id).single();
  const { data: tracks } = await supabaseAdmin.from("audio_tracks")
    .select("language,label,media_assets(source_object_key)").eq("film_id", job.film_id)
    .order("is_default", { ascending: false });
  if (!video?.source_object_key) throw new Error("Source video object is missing");
  const root = join(process.cwd(), "runtime", "encode-jobs", job.id);
  const input = join(root, "input");
  const output = join(root, "output");
  await fs.mkdir(input, { recursive: true });
  await fs.mkdir(output, { recursive: true });
  try {
    const client = spacesClient();
    await download(client, video.source_object_key, join(input, "video"));
    const videoReady = await supabaseAdmin.from("media_assets")
      .update({ status: "ready" })
      .eq("id", job.source_video_id);
    if (videoReady.error) throw videoReady.error;
    const usableTracks = ((tracks ?? []) as unknown as Track[]).filter((track) => track.media_assets?.source_object_key);
    await Promise.all(usableTracks.map((track, i) =>
      download(client, track.media_assets!.source_object_key, join(input, `audio-${i}`))));
    for (const track of usableTracks) {
      const audioReady = await supabaseAdmin.from("media_assets")
        .update({ status: "ready" })
        .eq("source_object_key", track.media_assets!.source_object_key);
      if (audioReady.error) throw audioReady.error;
    }

    const videoDir = join(output, "video");
    await fs.mkdir(videoDir, { recursive: true });
    await execFileAsync("ffmpeg", [
      "-y", "-i", join(input, "video"), "-map", "0:v:0", "-r", "24", "-fps_mode", "cfr",
      "-c:v", "libx264", "-profile:v", "main", "-crf", "20", "-sc_threshold", "0",
      "-g", "480", "-keyint_min", "480", "-force_key_frames", "expr:gte(t,n_forced*20)",
      "-f", "hls", "-hls_time", "20", "-hls_playlist_type", "vod", "-hls_segment_type", "fmp4",
      "-hls_fmp4_init_filename", "init.mp4", "-hls_segment_filename",
      join(videoDir, "segment-%03d.m4s"), join(videoDir, "index.m3u8"),
    ], { maxBuffer: 1024 * 1024 * 4 });

    for (let i = 0; i < usableTracks.length; i++) {
      const track = usableTracks[i];
      const audioDir = join(output, "audio", track.language);
      await fs.mkdir(audioDir, { recursive: true });
      await execFileAsync("ffmpeg", [
        "-y", "-i", join(input, `audio-${i}`), "-map", "0:a:0", "-vn", "-c:a", "aac",
        "-ar", "48000", "-b:a", "192k", "-f", "hls", "-hls_time", "20",
        "-hls_playlist_type", "vod", "-hls_segment_type", "fmp4",
        "-hls_fmp4_init_filename", "init.mp4", "-hls_segment_filename",
        join(audioDir, "segment-%03d.m4s"), join(audioDir, "index.m3u8"),
      ], { maxBuffer: 1024 * 1024 * 4 });
    }
    const lines = ["#EXTM3U", "#EXT-X-VERSION:7"];
    usableTracks.forEach((track, i) => lines.push(
      `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",LANGUAGE="${track.language}",NAME="${track.label}",DEFAULT=${i === 0 ? "YES" : "NO"},AUTOSELECT=YES,URI="audio/${track.language}/index.m3u8"`));
    lines.push(`#EXT-X-STREAM-INF:BANDWIDTH=2500000${usableTracks.length ? ',AUDIO="audio"' : ""}`, "video/index.m3u8");
    await fs.writeFile(join(output, "master.m3u8"), `${lines.join("\n")}\n`);

    const versionResult = await supabaseAdmin.from("film_releases").select("version")
      .eq("film_id", job.film_id).order("version", { ascending: false }).limit(1);
    const version = (versionResult.data?.[0]?.version ?? 0) + 1;
    const prefix = `films/${job.film_id}/v${version}`;
    await uploadDirectory(client, output, prefix);
    await exportMetadata(client, job.film_id, prefix);
    const masterKey = `${prefix}/master.m3u8`;
    const release = await supabaseAdmin.from("film_releases").insert({
      film_id: job.film_id, version, status: "draft", master_object_key: masterKey,
      cdn_master_url: objectUrl(masterKey), encoding_job_id: job.id,
    });
    if (release.error) throw release.error;
    const filmUpdate = await supabaseAdmin
      .from("videos")
      .update({ media_asset_id: job.source_video_id })
      .eq("id", job.film_id);
    if (filmUpdate.error) throw filmUpdate.error;
    const updated = await supabaseAdmin.from("encoding_jobs").update({
      status: "completed", output_prefix: prefix, completed_at: new Date().toISOString(),
    }).eq("id", job.id);
    if (updated.error) throw updated.error;
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

export async function runWorker(pollMs = 5000): Promise<void> {
  for (;;) {
    const { data: jobs } = await supabaseAdmin.from("encoding_jobs").select("id")
      .eq("status", "queued").order("created_at").limit(1);
    const job = jobs?.[0];
    if (!job) { await sleep(pollMs); continue; }
    const claimed = await supabaseAdmin.from("encoding_jobs").update({
      status: "processing", started_at: new Date().toISOString(),
      attempts: 1,
    }).eq("id", job.id).eq("status", "queued").select("id").maybeSingle();
    if (!claimed.data) continue;
    try {
      await processEncodingJob(job.id);
    } catch (error) {
      await supabaseAdmin.from("encoding_jobs").update({
        status: "failed", error_message: error instanceof Error ? error.message : "Encoding failed",
      }).eq("id", job.id);
    }
  }
}

if (process.argv.some((arg) => arg.endsWith("encode.ts") || arg.endsWith("encode.js")))
  void runWorker();
