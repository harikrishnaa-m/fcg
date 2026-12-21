import { supabaseAdmin } from "../config/supabase";

export const SOURCE_LOCALE = "en";
export const LOCALE_LABELS: Record<string, string> = {
  en: "English",
  es: "Español",
  hi: "हिन्दी",
};

export type Cue = { start_ms: number; end_ms: number; text: string };

/* ---------- reading SRT or VTT (the same parser handles both) ---------- */

const CUE_TIME =
  /^\s*((?:\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{1,3})\s*-->\s*((?:\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{1,3})/;

function parseClock(s: string): number {
  const parts = s.replace(",", ".").split(":");
  const [sec, frac = "0"] = parts.pop()!.split(".");
  const minutes = Number(parts.pop() ?? 0);
  const hours = Number(parts.pop() ?? 0);
  return (
    ((hours * 60 + minutes) * 60 + Number(sec)) * 1000 +
    Number(frac.padEnd(3, "0").slice(0, 3))
  );
}

export function parseSubtitles(raw: string) {
  const errors: string[] = [];
  const warnings: string[] = [];
  const cues: Cue[] = [];

  const text = raw
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .trim();
  text.split(/\n{2,}/).forEach((block, bi) => {
    const lines = block.split("\n");
    if (/^(WEBVTT|NOTE|STYLE|REGION)\b/.test(lines[0].trim())) return; // VTT header blocks

    const ti = lines.findIndex((l) => l.includes("-->"));
    if (ti === -1)
      return void errors.push(`Block ${bi + 1}: no timing line found`);
    const m = CUE_TIME.exec(lines[ti]);
    if (!m)
      return void errors.push(
        `Block ${bi + 1}: cannot read the time "${lines[ti].trim()}"`
      );

    const cueText = lines
      .slice(ti + 1)
      .map((l) => l.trim())
      .filter(Boolean)
      .join("\n");
    if (!cueText)
      return void warnings.push(`Block ${bi + 1}: empty cue skipped`);
    cues.push({
      start_ms: parseClock(m[1]),
      end_ms: parseClock(m[2]),
      text: cueText,
    });
  });

  if (!cues.length && !errors.length)
    errors.push("No subtitle cues were found in the file");
  if (cues.length > 5000) errors.push("Too many cues (the limit is 5000)");

  cues.forEach((c, i) => {
    if (c.end_ms <= c.start_ms)
      errors.push(`Cue ${i + 1}: the end must be after the start`);
    if (c.text.length > 1000)
      errors.push(`Cue ${i + 1}: text is longer than 1000 characters`);
  });

  if (cues.some((c, i) => i > 0 && c.start_ms < cues[i - 1].start_ms)) {
    cues.sort((a, b) => a.start_ms - b.start_ms);
    warnings.push("Cues were not in time order, so they were sorted");
  }
  cues.forEach((c, i) => {
    if (i > 0 && c.start_ms < cues[i - 1].end_ms)
      warnings.push(`Cue ${i + 1} overlaps the previous cue`);
    if (c.text.split("\n").length > 2)
      warnings.push(`Cue ${i + 1} has more than 2 lines`);
    if (c.end_ms - c.start_ms > 10000)
      warnings.push(`Cue ${i + 1} stays on screen for more than 10 seconds`);
  });

  return { cues, errors, warnings: warnings.slice(0, 50) };
}

/* ---------- writing WebVTT ---------- */

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

export function msToClock(ms: number): string {
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(ms % 1000, 3)}`;
}

export function toVtt(cues: Cue[]): string {
  const body = cues
    .map(
      (c, i) =>
        `${i + 1}\n${msToClock(c.start_ms)} --> ${msToClock(
          c.end_ms
        )}\n${c.text.replace(/-->/g, "->")}\n`
    )
    .join("\n");
  return `WEBVTT\n\n${body}`;
}

/* ---------- database helpers ---------- */

// the database returns at most 1000 rows per request, so read in pages
export async function fetchLines(trackId: string) {
  const out: any[] = [];
  const size = 1000;
  for (let from = 0; ; from += size) {
    const { data, error } = await supabaseAdmin
      .from("subtitle_lines")
      .select("*")
      .eq("track_id", trackId)
      .order("line_no")
      .range(from, from + size - 1);
    if (error) throw error;
    out.push(...(data ?? []));
    if (!data || data.length < size) break;
  }
  return out;
}

/* ---------- translation view ---------- */

export type LineStatus = "missing" | "needs_review" | "stale" | "ok";

export function mergeLines(english: any[], translation: any[]) {
  const byNo = new Map(translation.map((t) => [t.line_no, t]));
  return english.map((en) => {
    const tr = byNo.get(en.line_no);
    let status: LineStatus = "ok";
    if (!tr) status = "missing";
    else if (tr.origin === "machine" && !tr.reviewed) status = "needs_review";
    else if (tr.source_text !== en.text) status = "stale";
    return {
      line_no: en.line_no,
      start_ms: en.start_ms,
      end_ms: en.end_ms,
      start: msToClock(en.start_ms),
      end: msToClock(en.end_ms),
      source_text: en.text as string,
      text: (tr?.text ?? null) as string | null,
      origin: (tr?.origin ?? null) as string | null,
      reviewed: (tr?.reviewed ?? null) as boolean | null,
      status,
      updated_at: tr?.updated_at ?? null,
    };
  });
}

export function statsOf(
  merged: ReturnType<typeof mergeLines>,
  translationCount: number,
  englishCount: number
) {
  const count = (s: LineStatus) => merged.filter((m) => m.status === s).length;
  return {
    total: merged.length,
    translated: merged.filter((m) => m.text !== null).length,
    missing: count("missing"),
    needs_review: count("needs_review"),
    stale: count("stale"),
    orphans:
      Math.max(
        0,
        translationCount - merged.filter((m) => m.text !== null).length - 0
      ) && translationCount > englishCount
        ? translationCount - englishCount
        : 0,
  };
}

export function blockersOf(stats: ReturnType<typeof statsOf>): string[] {
  const out: string[] = [];
  if (stats.missing)
    out.push(`${stats.missing} line(s) are not translated yet`);
  if (stats.needs_review)
    out.push(
      `${stats.needs_review} machine-translated line(s) need a person to review them`
    );
  if (stats.stale)
    out.push(`${stats.stale} line(s) were written against older English text`);
  return out;
}

export const derivedStatus = (t: any) =>
  !t.published_vtt ? "draft" : t.dirty ? "published_with_changes" : "published";
