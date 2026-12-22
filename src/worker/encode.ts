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
import { LOCALES } from "../services/content.service";
import { buildTimeline } from "../services/timeline.service";

const execFileAsync = promisify(execFile);
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const MAX_ATTEMPTS = 3;
const HEARTBEAT_MS = 30_000;
const STALE_MS = 5 * 60_000; // a processing job with no heartbeat for this long has lost its worker
const AUDIO_CODEC = "mp4a.40.2"; // AAC-LC, what ffmpeg's aac encoder writes

type Track = { language: string; label: string; media_assets: { source_object_key: string } | null };
export type Rendition = { language: string; label: string; input: string; isDefault: boolean };
type Film = { id: string; slug: string; runtime_ms: number | null };

const log = (...args: unknown[]) => console.log(new Date().toISOString(), "[worker]", ...args);

async function download(client: S3Client, key: string, destination: string) {
  const result = await client.send(getObjectCommand(key));
  if (!result.Body) throw new Error(`Spaces object is empty: ${key}`);
  const body = result.Body instanceof Readable
    ? result.Body
    : Readable.from(result.Body as AsyncIterable<Uint8Array>);
  await pipeline(body, createWriteStream(destination));
}

async function ffmpeg(args: string[], cwd: string) {
  await execFileAsync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-nostats", ...args], {
    cwd,
    maxBuffer: 1024 * 1024 * 16,
  });
}

export async function probe(file: string) {
  const { stdout } = await execFileAsync("ffprobe", [
    "-v", "error", "-show_entries", "stream=codec_type,width,height", "-of", "json", file,
  ]);
  const streams = (JSON.parse(stdout).streams ?? []) as {
    codec_type: string; width?: number; height?: number;
  }[];
  const video = streams.find((s) => s.codec_type === "video");
  if (!video) throw new Error("The source file has no video stream");
  return {
    width: video.width,
    height: video.height,
    hasAudio: streams.some((s) => s.codec_type === "audio"),
  };
}

/* the exact RFC 6381 codec string, read from the avcC box of the init segment */
async function avcCodec(initFile: string): Promise<string | null> {
  const buf = await fs.readFile(initFile);
  const at = buf.indexOf("avcC");
  if (at < 0 || at + 8 > buf.length) return null;
  const hex = (n: number) => n.toString(16).padStart(2, "0");
  return `avc1.${hex(buf[at + 5])}${hex(buf[at + 6])}${hex(buf[at + 7])}`;
}

/* peak segment bitrate of a media playlist, which is what HLS BANDWIDTH means */
async function peakBitrate(dir: string): Promise<number> {
  const text = await fs.readFile(join(dir, "index.m3u8"), "utf8");
  let duration = 0;
  let peak = 0;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("#EXTINF:")) duration = parseFloat(line.slice(8));
    else if (line && !line.startsWith("#") && duration > 0) {
      const { size } = await fs.stat(join(dir, line));
      peak = Math.max(peak, Math.ceil((size * 8) / duration));
      duration = 0;
    }
  }
  return peak;
}

function mimeType(file: string): string {
  const audio = file.startsWith("audio/") || file.startsWith("audio\\");
  if (file.endsWith(".m3u8")) return "application/vnd.apple.mpegurl";
  if (file.endsWith(".m4s")) return audio ? "audio/iso.segment" : "video/iso.segment";
  if (file.endsWith(".mp4")) return audio ? "audio/mp4" : "video/mp4";
  return "application/octet-stream";
}

async function uploadDirectory(client: S3Client, directory: string, prefix: string) {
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
    const rel = relative(directory, file);
    const key = `${prefix}/${rel.replace(/\\/g, "/")}`;
    await client.send(putObjectCommand(key, await fs.readFile(file), mimeType(rel)));
  }
  return files.length;
}

/* the release's data files, built from the same payload the public timeline API serves */
async function exportMetadata(
  client: S3Client,
  film: Film,
  prefix: string,
  version: number,
  audio: Rendition[]
) {
  const put = (key: string, body: string, type: string) =>
    client.send(putObjectCommand(`${prefix}/${key}`, Buffer.from(body), type));

  for (const locale of LOCALES) {
    const timeline = { ...(await buildTimeline(film, locale, "live")), version };
    const json = JSON.stringify(timeline);
    await put(`timeline.${locale}.json`, json, "application/json");
    if (locale === "en") await put("timeline.json", json, "application/json");
    await put(`cards.${locale}.json`, JSON.stringify(timeline.cards), "application/json");
  }

  const { data: subtitles, error } = await supabaseAdmin
    .from("subtitle_tracks")
    .select("locale,published_vtt,published_at")
    .eq("video_id", film.id)
    .not("published_vtt", "is", null);
  if (error) throw error;
  for (const track of subtitles ?? [])
    await put(`subtitles/${track.locale}.vtt`, track.published_vtt as string, "text/vtt; charset=utf-8");

  const metadata = {
    schema: 1,
    film_id: film.id,
    film: film.slug,
    version,
    fps: 24,
    duration_ms: film.runtime_ms,
    generated_at: new Date().toISOString(),
    master: "master.m3u8",
    locales: LOCALES,
    audio: audio.map((a) => ({
      language: a.language,
      label: a.label,
      default: a.isDefault,
      playlist: `audio/${a.language}/index.m3u8`,
    })),
    subtitles: (subtitles ?? []).map((t) => ({
      locale: t.locale,
      published_at: t.published_at,
      file: `subtitles/${t.locale}.vtt`,
    })),
  };
  await put("metadata.json", JSON.stringify(metadata), "application/json");
}

// relative names: ffmpeg runs inside the rendition's folder (cwd), because it writes
// the fMP4 init segment relative to the working directory, not next to the playlist
const HLS_ARGS = [
  "-f", "hls", "-hls_time", "20", "-hls_playlist_type", "vod", "-hls_segment_type", "fmp4",
  "-hls_fmp4_init_filename", "init.mp4",
  "-hls_segment_filename", "segment-%05d.m4s", "index.m3u8",
];

/* video, one audio playlist per rendition, and the master playlist, into `output` */
export async function encodeHls(
  sourceVideo: string,
  source: { width?: number; height?: number },
  renditions: Rendition[],
  output: string
) {
  const videoDir = join(output, "video");
  await fs.mkdir(videoDir, { recursive: true });
  await ffmpeg([
    "-y", "-i", sourceVideo, "-map", "0:v:0", "-an", "-r", "24", "-fps_mode", "cfr",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-profile:v", "main", "-crf", "20", "-sc_threshold", "0",
    "-g", "480", "-keyint_min", "480", "-force_key_frames", "expr:gte(t,n_forced*20)",
    ...HLS_ARGS,
  ], videoDir);

  let audioPeak = 0;
  for (const rendition of renditions) {
    const audioDir = join(output, "audio", rendition.language);
    await fs.mkdir(audioDir, { recursive: true });
    await ffmpeg([
      "-y", "-i", rendition.input, "-map", "0:a:0", "-vn", "-c:a", "aac",
      "-ar", "48000", "-b:a", "192k", ...HLS_ARGS,
    ], audioDir);
    audioPeak = Math.max(audioPeak, await peakBitrate(audioDir));
  }

  const videoCodec = await avcCodec(join(videoDir, "init.mp4"));
  const bandwidth = (await peakBitrate(videoDir)) + audioPeak;
  const quoted = (s: string) => s.replace(/"/g, "'");
  const lines = ["#EXTM3U", "#EXT-X-VERSION:7", "#EXT-X-INDEPENDENT-SEGMENTS"];
  for (const r of renditions)
    lines.push(
      `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",LANGUAGE="${r.language}",NAME="${quoted(r.label)}",` +
      `DEFAULT=${r.isDefault ? "YES" : "NO"},AUTOSELECT=YES,URI="audio/${r.language}/index.m3u8"`
    );
  const attrs = [`BANDWIDTH=${bandwidth}`];
  if (videoCodec) attrs.push(`CODECS="${videoCodec},${AUDIO_CODEC}"`);
  if (source.width && source.height) attrs.push(`RESOLUTION=${source.width}x${source.height}`);
  attrs.push("FRAME-RATE=24.000", 'AUDIO="audio"');
  lines.push(`#EXT-X-STREAM-INF:${attrs.join(",")}`, "video/index.m3u8");
  await fs.writeFile(join(output, "master.m3u8"), `${lines.join("\n")}\n`);
}

export async function processEncodingJob(jobId: string): Promise<void> {
  const { data: job, error } = await supabaseAdmin.from("encoding_jobs")
    .select("id,film_id,source_video_id").eq("id", jobId).maybeSingle();
  if (error || !job) throw error ?? new Error("Encoding job not found");
  const [filmRes, videoRes, tracksRes] = await Promise.all([
    supabaseAdmin.from("videos").select("id,slug,runtime_ms").eq("id", job.film_id).single(),
    supabaseAdmin.from("media_assets").select("source_object_key").eq("id", job.source_video_id).single(),
    supabaseAdmin.from("audio_tracks")
      .select("language,label,media_assets(source_object_key)").eq("film_id", job.film_id)
      .order("is_default", { ascending: false }),
  ]);
  for (const r of [filmRes, videoRes, tracksRes]) if (r.error) throw r.error;
  const film = filmRes.data as Film;
  const video = videoRes.data;
  if (!video?.source_object_key) throw new Error("Source video object is missing");

  const root = join(process.cwd(), "runtime", "encode-jobs", job.id);
  const input = join(root, "input");
  const output = join(root, "output");
  await fs.rm(root, { recursive: true, force: true }); // leftovers from a crashed attempt
  await fs.mkdir(input, { recursive: true });
  await fs.mkdir(output, { recursive: true });

  const heartbeat = setInterval(() => {
    void supabaseAdmin.from("encoding_jobs")
      .update({ heartbeat_at: new Date().toISOString() }).eq("id", job.id)
      .then(({ error: e }) => { if (e) log("heartbeat failed", job.id, e.message); });
  }, HEARTBEAT_MS);

  try {
    const client = spacesClient();
    const sourceVideo = join(input, "video");
    await download(client, video.source_object_key, sourceVideo);
    const videoReady = await supabaseAdmin.from("media_assets")
      .update({ status: "ready" })
      .eq("id", job.source_video_id);
    if (videoReady.error) throw videoReady.error;
    const source = await probe(sourceVideo);

    const usableTracks = ((tracksRes.data ?? []) as unknown as Track[])
      .filter((track) => track.media_assets?.source_object_key);
    await Promise.all(usableTracks.map((track, i) =>
      download(client, track.media_assets!.source_object_key, join(input, `audio-${i}`))));
    for (const track of usableTracks) {
      const audioReady = await supabaseAdmin.from("media_assets")
        .update({ status: "ready" })
        .eq("source_object_key", track.media_assets!.source_object_key);
      if (audioReady.error) throw audioReady.error;
    }

    // uploaded tracks win; with none, the source video's own sound is the only track
    const renditions: Rendition[] = usableTracks.map((track, i) => ({
      language: track.language,
      label: track.label,
      input: join(input, `audio-${i}`),
      isDefault: i === 0,
    }));
    if (!renditions.length) {
      if (!source.hasAudio)
        throw new Error("No audio: upload an audio track or use a source video that has sound");
      renditions.push({ language: "und", label: "Original", input: sourceVideo, isDefault: true });
    }

    log(job.id, `encoding video and ${renditions.length} audio rendition(s)`);
    await encodeHls(sourceVideo, source, renditions, output);

    const versionResult = await supabaseAdmin.from("film_releases").select("version")
      .eq("film_id", job.film_id).order("version", { ascending: false }).limit(1);
    if (versionResult.error) throw versionResult.error;
    const version = (versionResult.data?.[0]?.version ?? 0) + 1;
    const prefix = `films/${job.film_id}/v${version}`;
    const count = await uploadDirectory(client, output, prefix);
    await exportMetadata(client, film, prefix, version, renditions);
    log(job.id, `uploaded ${count} media files to ${prefix}`);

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
      status: "completed", output_prefix: prefix, error_message: null,
      completed_at: new Date().toISOString(),
    }).eq("id", job.id);
    if (updated.error) throw updated.error;
  } finally {
    clearInterval(heartbeat);
    await fs.rm(root, { recursive: true, force: true });
  }
}

/* put a job back in the queue, or fail it once it has used all its attempts */
async function requeueOrFail(id: string, attempts: number, message: string, fromStatus: string) {
  const status = attempts >= MAX_ATTEMPTS ? "failed" : "queued";
  const { error } = await supabaseAdmin.from("encoding_jobs")
    .update({ status, error_message: message })
    .eq("id", id).eq("status", fromStatus);
  if (error) log("could not update job", id, error.message);
  else log(id, status === "failed" ? `failed after ${attempts} attempt(s): ${message}` : `requeued: ${message}`);
}

/* jobs whose worker died mid-encode (crash, redeploy) stop beating and are picked up again */
async function recoverStaleJobs() {
  const cutoff = new Date(Date.now() - STALE_MS).toISOString();
  const { data, error } = await supabaseAdmin.from("encoding_jobs")
    .select("id,attempts")
    .eq("status", "processing")
    .or(`heartbeat_at.lt."${cutoff}",and(heartbeat_at.is.null,started_at.lt."${cutoff}")`);
  if (error) throw error;
  for (const job of data ?? [])
    await requeueOrFail(job.id, job.attempts, "The worker stopped while encoding", "processing");
}

let current: { id: string; attempts: number } | null = null;
let stopping = false;

/* a stop (redeploy, docker stop) is not the job's fault: hand it back without using an attempt */
async function stop(signal: string) {
  if (stopping) return;
  stopping = true;
  log(`${signal} received, stopping`);
  if (current) {
    const { error } = await supabaseAdmin.from("encoding_jobs")
      .update({ status: "queued", attempts: current.attempts - 1, error_message: "Interrupted by a worker restart" })
      .eq("id", current.id).eq("status", "processing");
    log(current.id, error ? `could not requeue: ${error.message}` : "requeued for the next worker");
  }
  process.exit(0);
}

export async function runWorker(pollMs = 5000): Promise<void> {
  log("started");
  process.on("SIGTERM", () => void stop("SIGTERM"));
  process.on("SIGINT", () => void stop("SIGINT"));
  let lastRecovery = 0;
  while (!stopping) {
    try {
      if (Date.now() - lastRecovery > 60_000) {
        await recoverStaleJobs();
        lastRecovery = Date.now();
      }
      const { data: jobs, error } = await supabaseAdmin.from("encoding_jobs").select("id,attempts")
        .eq("status", "queued").order("created_at").limit(1);
      if (error) throw error;
      const job = jobs?.[0];
      if (!job) { await sleep(pollMs); continue; }
      const attempts = (job.attempts ?? 0) + 1;
      const now = new Date().toISOString();
      const claimed = await supabaseAdmin.from("encoding_jobs").update({
        status: "processing", started_at: now, heartbeat_at: now, attempts,
      }).eq("id", job.id).eq("status", "queued").select("id").maybeSingle();
      if (!claimed.data) continue; // another worker took it
      log(job.id, `claimed (attempt ${attempts} of ${MAX_ATTEMPTS})`);
      current = { id: job.id, attempts };
      try {
        await processEncodingJob(job.id);
        log(job.id, "completed");
      } catch (e) {
        if (stopping) return; // stop() already handed the job back
        const message = e instanceof Error ? e.message : "Encoding failed";
        await requeueOrFail(job.id, attempts, message.slice(0, 2000), "processing");
        await sleep(pollMs);
      } finally {
        current = null;
      }
    } catch (e) {
      log("poll failed:", e instanceof Error ? e.message : e);
      await sleep(pollMs);
    }
  }
}

if (process.argv.some((arg) => arg.endsWith("encode.ts") || arg.endsWith("encode.js")))
  void runWorker();
