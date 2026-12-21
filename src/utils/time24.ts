import { z } from "zod";

export const FPS = 24;
export const FRAME_MS = 1000 / FPS;

export const frameToMs = (frame: number) => Math.round((frame * 1000) / FPS);
export const msToFrame = (ms: number) => Math.round((ms * FPS) / 1000);
export const isOnGrid = (ms: number) =>
  Number.isInteger(ms) && frameToMs(msToFrame(ms)) === ms;
export const snapToGrid = (ms: number) => frameToMs(msToFrame(ms));

const pad = (n: number) => String(n).padStart(2, "0");

/* hh:mm:ss:ff at 24 FPS, ff from 00 to 23 */
export function parseTimecode(tc: string): number | null {
  const m = /^(\d{1,2}):(\d{2}):(\d{2}):(\d{2})$/.exec(tc.trim());
  if (!m) return null;
  const [h, mi, s, f] = m.slice(1).map(Number);
  if (mi > 59 || s > 59 || f >= FPS) return null;
  return frameToMs(((h * 60 + mi) * 60 + s) * FPS + f);
}

export function formatTimecode(ms: number): string {
  const frames = msToFrame(ms);
  const f = frames % FPS;
  const secs = Math.floor(frames / FPS);
  return `${pad(Math.floor(secs / 3600))}:${pad(
    Math.floor(secs / 60) % 60
  )}:${pad(secs % 60)}:${pad(f)}`;
}

/* a time sent as milliseconds or as a timecode; it must sit on the 24 FPS frame grid */
export const timeInput = z
  .union([z.number(), z.string()])
  .transform((v, ctx): number => {
    let ms: number | null;
    if (typeof v === "number") ms = v;
    else if (/^\d+$/.test(v.trim())) ms = Number(v.trim());
    else ms = parseTimecode(v);

    if (ms === null || !Number.isInteger(ms) || ms < 0) {
      ctx.addIssue({
        code: "custom",
        message:
          "Use milliseconds or a timecode like 00:01:02:05 (hh:mm:ss:ff at 24 FPS)",
      });
      return z.NEVER;
    }
    if (!isOnGrid(ms)) {
      const near = snapToGrid(ms);
      ctx.addIssue({
        code: "custom",
        message: `${ms} ms is not on the 24 FPS frame grid. The nearest valid value is ${near} ms (${formatTimecode(
          near
        )})`,
      });
      return z.NEVER;
    }
    return ms;
  });

/* a time from the studio: ms or timecode. snap: true rounds a paused player time to the nearest frame */
export function parseTimeValue(
  v: number | string,
  snap: boolean
): { ok: true; ms: number } | { ok: false; error: string } {
  let ms: number | null;
  if (typeof v === "number") ms = v;
  else if (/^\d+(\.\d+)?$/.test(v.trim())) ms = Number(v.trim());
  else ms = parseTimecode(v);

  if (ms === null || !Number.isFinite(ms) || ms < 0)
    return {
      ok: false,
      error:
        "Use milliseconds or a timecode like 00:01:02:05 (hh:mm:ss:ff at 24 FPS)",
    };
  if (snap) return { ok: true, ms: snapToGrid(ms) };

  if (!Number.isInteger(ms) || !isOnGrid(ms)) {
    const near = snapToGrid(ms);
    return {
      ok: false,
      error: `${ms} ms is not on the 24 FPS frame grid. The nearest valid value is ${near} ms (${formatTimecode(
        near
      )}). Send snap: true to round automatically`,
    };
  }
  return { ok: true, ms };
}
