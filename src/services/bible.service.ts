import { supabaseAdmin } from "../config/supabase";
import { BOOK_NAME, lookupBook, normBook } from "./bible.books";

/* source types whose passage must come from licensed text */
export const SCRIPTURE_SOURCE_TYPES = ["torah", "scripture"];

export type Range = {
  c1: number;
  v1: number | null;
  c2: number;
  v2: number | null;
};
type Verse = { chapter: number; verse: number; text: string };
type Fail = { ok: false; error: string };
const fail = (error: string): Fail => ({ ok: false, error });

const DASH = /[\u2010-\u2015\u2212]/g;

export const versionHint = (reference: string): string | null =>
  /\(([^)]{1,30})\)\s*$/.exec(reference)?.[1].trim() ?? null;

export function aliasesFrom(
  bookNames: Record<string, string> | null | undefined
) {
  const m = new Map<string, string>();
  for (const [osis, name] of Object.entries(bookNames ?? {}))
    m.set(normBook(name), osis);
  return m;
}

/* "Genesis 35:18-20", "1 John 3:16", "Ps 23", "Jer 31:15; Matt 2:17-18", "Gen 3:1-4:2" */
export function parseReference(
  input: string,
  extra?: Map<string, string>
): { ok: true; book: string; ranges: Range[] } | Fail {
  let text = input.replace(DASH, "-").replace(/\s+/g, " ").trim();
  text = text.replace(/\(([^)]{1,30})\)\s*$/, "").trim(); // the (VERSION) suffix is handled separately

  const m = /^([1-3]?\s*[^\d:;,-]+?)\s*(\d[\d\s:;,-]*)$/.exec(text);
  if (!m)
    return fail(
      `Cannot read the reference "${input}". Use a form like Genesis 35:18-20`
    );

  const book = lookupBook(m[1], extra);
  if (!book) return fail(`Unknown book "${m[1].trim()}"`);

  const rest = m[2].trim();
  const segments = rest
    .split(/[;,]/)
    .map((s) => s.replace(/\s+/g, ""))
    .filter(Boolean);
  if (!segments.length || segments.length > 10)
    return fail("A reference can have between 1 and 10 parts");

  const hasColon = rest.includes(":");
  const ranges: Range[] = [];
  let chapter: number | null = null;

  for (const seg of segments) {
    let p = /^(\d+):(\d+)(?:-(?:(\d+):)?(\d+))?$/.exec(seg);
    if (p) {
      const c1 = +p[1],
        v1 = +p[2];
      const c2 = p[3] ? +p[3] : c1;
      const v2 = p[4] ? +p[4] : v1;
      chapter = c2;
      ranges.push({ c1, v1, c2, v2 });
      continue;
    }
    p = /^(\d+)(?:-(\d+))?$/.exec(seg);
    if (!p) return fail(`Cannot read "${seg}" in the reference`);
    if (!hasColon) {
      ranges.push({ c1: +p[1], v1: null, c2: p[2] ? +p[2] : +p[1], v2: null });
      continue;
    }
    if (chapter === null)
      return fail("A chapter is needed before a verse number");
    ranges.push({
      c1: chapter,
      v1: +p[1],
      c2: chapter,
      v2: p[2] ? +p[2] : +p[1],
    });
  }

  for (const r of ranges) {
    const nums = [r.c1, r.c2, ...(r.v1 === null ? [] : [r.v1, r.v2 as number])];
    if (nums.some((n) => n < 1 || n > 200))
      return fail("Chapter and verse numbers must be between 1 and 200");
    if (
      r.c2 < r.c1 ||
      (r.c1 === r.c2 && r.v1 !== null && (r.v2 as number) < r.v1)
    )
      return fail("The end of a range comes before its start");
  }
  return { ok: true, book, ranges };
}

export function formatReference(
  book: string,
  ranges: Range[],
  version: any
): string {
  const name = version.book_names?.[book] ?? BOOK_NAME.get(book) ?? book;
  const parts = ranges.map((r) => {
    if (r.v1 === null)
      return r.c1 === r.c2 ? `${r.c1}` : `${r.c1}\u2013${r.c2}`;
    if (r.c1 === r.c2)
      return r.v1 === r.v2 ? `${r.c1}:${r.v1}` : `${r.c1}:${r.v1}\u2013${r.v2}`;
    return `${r.c1}:${r.v1}\u2013${r.c2}:${r.v2}`;
  });
  return `${name} ${parts.join("; ")} (${version.code})`;
}

/* ---------- versions and licence checks ---------- */

export async function loadVersion(code: string) {
  const { data, error } = await supabaseAdmin
    .from("bible_versions")
    .select("*")
    .eq("code", code.toUpperCase())
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function defaultVersionFor(locale: string) {
  const { data, error } = await supabaseAdmin
    .from("bible_versions")
    .select("*")
    .eq("locale", locale)
    .eq("is_default", true)
    .eq("active", true)
    .maybeSingle();
  if (error) throw error;
  return data;
}

export function licenceProblem(v: any): string | null {
  if (!v.active) return `${v.code} is not active yet`;
  if (
    v.license_expires_on &&
    v.license_expires_on < new Date().toISOString().slice(0, 10)
  )
    return `The licence for ${v.code} expired on ${v.license_expires_on}`;
  return null;
}

/* ---------- reading the licensed text ---------- */

async function readVerses(
  version: any,
  book: string,
  ranges: Range[]
): Promise<{ ok: true; verses: Verse[] } | Fail> {
  const verses: Verse[] = [];
  const seen = new Set<string>();

  for (const r of ranges) {
    if (r.c2 - r.c1 > 9)
      return fail("A passage cannot span more than 10 chapters");
    const { data, error } = await supabaseAdmin
      .from("bible_verses")
      .select("chapter,verse,text")
      .eq("version_code", version.code)
      .eq("book", book)
      .gte("chapter", r.c1)
      .lte("chapter", r.c2)
      .order("chapter")
      .order("verse")
      .limit(2000);
    if (error) throw error;

    const inside = ((data ?? []) as Verse[]).filter(
      (v) =>
        (v.chapter > r.c1 || r.v1 === null || v.verse >= r.v1) &&
        (v.chapter < r.c2 || r.v2 === null || v.verse <= r.v2)
    );
    const has = (c: number, v: number) =>
      inside.some((x) => x.chapter === c && x.verse === v);

    if (r.v1 === null) {
      if (!inside.length)
        return fail(`Chapter ${r.c1} is not in ${version.code}`);
    } else if (r.c1 === r.c2) {
      for (let v = r.v1; v <= (r.v2 as number); v++)
        if (!has(r.c1, v))
          return fail(`Verse ${r.c1}:${v} is not in ${version.code}`);
    } else {
      if (!has(r.c1, r.v1))
        return fail(`Verse ${r.c1}:${r.v1} is not in ${version.code}`);
      if (!has(r.c2, r.v2 as number))
        return fail(`Verse ${r.c2}:${r.v2} is not in ${version.code}`);
    }
    for (const v of inside) {
      const k = `${v.chapter}:${v.verse}`;
      if (!seen.has(k)) {
        seen.add(k);
        verses.push(v);
      }
    }
  }
  return { ok: true, verses };
}

export type Passage = {
  ok: true;
  reference: string;
  version: string;
  attribution: string | null;
  text: string;
  verses: Verse[];
  count: number;
};

/* version order: the one you name, then a (CODE) suffix that belongs to this language, then the language default */
export async function lookupPassage(
  reference: string,
  opts: { version?: string | null; locale: string }
): Promise<Passage | Fail> {
  let version: any = null;
  if (opts.version) {
    version = await loadVersion(opts.version);
    if (!version)
      return fail(`Bible version ${opts.version.toUpperCase()} does not exist`);
  } else {
    const hint = versionHint(reference);
    if (hint) {
      const v = await loadVersion(hint);
      if (v && v.locale === opts.locale) version = v;
    }
    if (!version) version = await defaultVersionFor(opts.locale);
  }
  if (!version)
    return fail(
      `No licensed Bible text is available for this language (${opts.locale}). An administrator needs to import and activate a version.`
    );

  const problem = licenceProblem(version);
  if (problem) return fail(problem);

  const parsed = parseReference(reference, aliasesFrom(version.book_names));
  if (!parsed.ok) return parsed;

  const read = await readVerses(version, parsed.book, parsed.ranges);
  if (!read.ok) return read;

  const limit = version.max_verses_per_passage;
  if (limit && read.verses.length > limit)
    return fail(
      `${version.code} allows quoting up to ${limit} verses at a time (this passage has ${read.verses.length})`
    );

  return {
    ok: true,
    reference: formatReference(parsed.book, parsed.ranges, version),
    version: version.code,
    attribution: version.attribution ?? null,
    text: read.verses.map((v) => v.text).join(" "),
    verses: read.verses,
    count: read.verses.length,
  };
}

/* ---------- filling the scripture fields of a card, article, etc. ---------- */

export function stripPassage(s: any) {
  const {
    passage: _a,
    passage_version: _b,
    passage_attribution: _c,
    passage_error: _d,
    bible_version: _e,
    ...rest
  } = s;
  return rest;
}

export async function enrichScripture(
  data: Record<string, any>,
  locale: string
) {
  const report = { resolved: 0, problems: [] as string[] };
  if (!Array.isArray(data.sources)) return { data, report };

  const sources: any[] = [];
  for (const [i, s] of data.sources.entries()) {
    if (!SCRIPTURE_SOURCE_TYPES.includes(s?.type)) {
      sources.push(s);
      continue;
    }

    const found = await lookupPassage(s.reference, {
      version: s.bible_version ?? null,
      locale,
    });
    if (found.ok) {
      const { passage_error: _drop, ...keep } = s;
      sources.push({
        ...keep,
        reference: found.reference,
        bible_version: found.version,
        passage: found.text,
        passage_version: found.version,
        passage_attribution: found.attribution,
      });
      report.resolved++;
    } else {
      sources.push({ ...stripPassage(s), passage_error: found.error });
      report.problems.push(`Source ${i + 1} (${s.reference}): ${found.error}`);
    }
  }
  return { data: { ...data, sources }, report };
}
