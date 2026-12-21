import { z } from "zod";
import type { Response } from "express";
import { supabaseAdmin } from "../config/supabase";
import type { Permission } from "./permissions";
import { formatTimestamp } from "../utils/time";
import { SCRIPTURE_SOURCE_TYPES } from "./bible.service";
import { formatTimecode } from "../utils/time24";
export const CONTENT_TYPES = [
  "card",
  "article",
  "backstory",
  "profile",
  "group",
  "ui_text",
  "topic",
] as const;
export type ContentType = (typeof CONTENT_TYPES)[number];
export const LOCALES = ["en", "es", "hi"] as const;
export const LINK_KINDS = [
  "related",
  "member",
  "article",
  "backstory",
  "profile",
] as const;
export const CARD_KINDS = [
  "place",
  "person",
  "event",
  "object",
  "term",
] as const; // edit to match your kinds
export const STATUSES = [
  "draft",
  "fact_check",
  "theology_review",
  "waiting_approval",
  "live",
] as const;
export type Status = (typeof STATUSES)[number];

export const pickLocale = (q: unknown) =>
  typeof q === "string" && (LOCALES as readonly string[]).includes(q)
    ? q
    : "en";

/* ---------- what each content type contains ---------- */
const fact = z.object({
  label: z.string().min(1).max(80),
  value: z.string().min(1).max(300),
});
const sources = z
  .array(
    z.object({
      type: z.string().min(1).max(30),
      reference: z.string().min(1).max(200),
      why: z.string().max(1000).optional(),
      passage: z.string().max(3000).optional(),
      bible_version: z.string().max(20).optional(),
      passage_version: z.string().max(20).optional(),
      passage_attribution: z.string().max(1000).nullable().optional(),
      passage_error: z.string().max(500).optional(),
    })
  )
  .max(20);

type Spec = {
  schema: z.ZodObject<any>;
  empty: Record<string, unknown>; // defaults filled in when a field is not sent
  needsSource: boolean; // at least one source is required before review
  titleField: string;
};

export const TYPE_SPEC: Record<ContentType, Spec> = {
  card: {
    schema: z.object({
      title: z.string().min(1).max(200),
      subtitle: z.string().max(300).nullable(),
      overview: z.array(z.string().min(1).max(2000)).max(10),
      on_screen: z.string().max(1000).nullable(),
      facts: z.array(fact).max(12),
      questions: z.array(z.string().min(1).max(500)).max(10),
      sources,
    }),
    empty: {
      subtitle: null,
      overview: [],
      on_screen: null,
      facts: [],
      questions: [],
      sources: [],
    },
    needsSource: true,
    titleField: "title",
  },
  article: {
    schema: z.object({
      title: z.string().min(1).max(200),
      summary: z.string().max(500).nullable(),
      body: z.string().max(50000),
      sources,
    }),
    empty: { summary: null, body: "", sources: [] },
    needsSource: true,
    titleField: "title",
  },
  backstory: {
    schema: z.object({
      title: z.string().min(1).max(200),
      body: z.string().max(50000),
      sources,
    }),
    empty: { body: "", sources: [] },
    needsSource: true,
    titleField: "title",
  },
  profile: {
    schema: z.object({
      name: z.string().min(1).max(200),
      summary: z.string().max(500).nullable(),
      body: z.string().max(50000),
      facts: z.array(fact).max(20),
      sources,
    }),
    empty: { summary: null, body: "", facts: [], sources: [] },
    needsSource: true,
    titleField: "name",
  },
  group: {
    schema: z.object({
      name: z.string().min(1).max(200),
      description: z.string().max(2000).nullable(),
      prompts: z.array(z.string().min(1).max(500)).max(12), // Group Mode study prompts
    }),
    empty: { description: null, prompts: [] },
    needsSource: false,
    titleField: "name",
  },
  topic: {
    schema: z.object({
      name: z.string().min(1).max(200),
      summary: z.string().max(500).nullable(),
      body: z.string().max(50000),
    }),
    empty: { summary: null, body: "" },
    needsSource: false,
    titleField: "name",
  },
  ui_text: {
    schema: z.object({
      value: z.string().min(1).max(2000),
      note: z.string().max(500).nullable(),
    }),
    empty: { note: null },
    needsSource: false,
    titleField: "value",
  },
};

export const titleOf = (type: ContentType, data: any): string | null =>
  data?.[TYPE_SPEC[type].titleField] ?? null;

/* merge a partial edit onto the current version and validate the result */
export function buildData(
  type: ContentType,
  current: Record<string, unknown> | null,
  patch: unknown
): { ok: true; data: Record<string, unknown> } | { ok: false; error: unknown } {
  const spec = TYPE_SPEC[type];
  const p = spec.schema.partial().safeParse(patch);
  if (!p.success) return { ok: false, error: p.error.flatten() };
  const merged = { ...spec.empty, ...(current ?? {}), ...p.data };
  const full = spec.schema.safeParse(merged);
  if (!full.success) return { ok: false, error: full.error.flatten() };
  return { ok: true, data: full.data };
}

const stable = (v: unknown): string =>
  JSON.stringify(v, (_k, val) =>
    val && typeof val === "object" && !Array.isArray(val)
      ? Object.fromEntries(
          Object.entries(val).sort(([a], [b]) => a.localeCompare(b))
        )
      : val
  );
export const sameData = (a: unknown, b: unknown) => stable(a) === stable(b);

export function readinessProblems(type: ContentType, data: any): string[] {
  const problems: string[] = [];
  if (TYPE_SPEC[type].needsSource && !data?.sources?.length)
    problems.push(`Every ${type} needs at least one source`);
  (data?.sources ?? []).forEach((s: any, i: number) => {
    if (
      SCRIPTURE_SOURCE_TYPES.includes(s?.type) &&
      (!s.passage || s.passage_error)
    )
      problems.push(
        `Source ${i + 1} (${s.reference}) has no licensed passage${
          s.passage_error ? ": " + s.passage_error : ""
        }`
      );
  });
  return problems;
}

/* ---------- who may act at each stage ---------- */
export function permissionToAdvance(
  status: Status,
  locale: string
): Permission | null {
  switch (status) {
    case "draft":
      return locale === "en" ? "content:write" : "content:translate";
    case "fact_check":
      return "review:fact_check";
    case "theology_review":
      return "review:theology";
    case "waiting_approval":
      return "content:approve";
    default:
      return null; // live
  }
}

/* what the status bar shows */
export function translationState(t: any): string {
  if (t.status === "live") return "live";
  return t.live_version_id ? "live_with_pending_changes" : t.status;
}

/* ---------- helpers ---------- */
export function sendRpcError(
  res: Response,
  error: { code?: string; message: string }
) {
  const status = (
    { P0404: 404, P0409: 409, P0403: 403, P0422: 422 } as Record<string, number>
  )[error.code ?? ""];
  if (!status) {
    console.error("RPC failed:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
  return res.status(status).json({ message: error.message });
}

export async function versionsByIds(ids: (string | null | undefined)[]) {
  const unique = [...new Set(ids.filter(Boolean))] as string[];
  const map = new Map<string, any>();
  if (!unique.length) return map;
  const { data, error } = await supabaseAdmin
    .from("content_versions")
    .select("id,version_no,data,origin,note,created_by,created_at")
    .in("id", unique);
  if (error) throw error;
  (data ?? []).forEach((v: any) => map.set(v.id, v));
  return map;
}

/* choose the requested language, falling back to English */
export function pickTranslation(
  translations: any[],
  locale: string,
  source: "working" | "live"
) {
  const field = source === "live" ? "live_version_id" : "current_version_id";
  const exact = translations.find((t) => t.locale === locale && t[field]);
  if (exact) return { t: exact, locale, fallback: false, field };
  const en = translations.find((t) => t.locale === "en" && t[field]);
  return en ? { t: en, locale: "en", fallback: locale !== "en", field } : null;
}

export function presentItem(item: any) {
  const card = Array.isArray(item.card) ? item.card[0] : item.card;
  return {
    id: item.id,
    type: item.type,
    video_id: item.video_id,
    key: item.key,
    anchor_ms: item.anchor_ms ?? null,
    appears_at: item.anchor_ms == null ? null : formatTimecode(item.anchor_ms),
    sort_order: item.sort_order,
    scene_id: item.scene_id ?? null,
    images: [
      ...(card?.picture_url
        ? [{ url: card.picture_url, label: card.picture_label ?? null }]
        : []),
      ...(Array.isArray(item.meta?.images)
        ? item.meta.images
            .filter((i: any) => typeof i?.url === "string")
            .map((i: any) => ({ url: i.url, label: i.caption ?? null }))
        : []),
    ],
    meta: item.meta,
    ...(card
      ? {
          card: {
            kind: card.kind,
            picture: {
              url: card.picture_url,
              label: card.picture_label,
              zoom: card.picture_zoom,
              focus: { x: card.focus_x, y: card.focus_y },
            },
          },
        }
      : {}),
    created_at: item.created_at,
    updated_at: item.updated_at,
  };
}
