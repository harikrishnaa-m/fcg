import { Router, Response } from "express";
import { z } from "zod";
import { supabaseAdmin } from "../../config/supabase";
import { AuthRequest } from "../../middleware/auth";
import { uuidParam } from "../../middleware/validate";
import { can, Role } from "../../services/permissions";
import { signedFrameUrl } from "../../services/playback";
import { performTransition } from "../../services/workflow";
import {
  LOCALES,
  permissionToAdvance,
  presentItem,
  titleOf,
  translationState,
  versionsByIds,
} from "../../services/content.service";
// import { formatTimestamp } from "../../utils/time";
import { formatTimecode } from "../../utils/time24";

const router = Router();
router.param("id", uuidParam);
router.param("locale", (_req, res, next, value) =>
  (LOCALES as readonly string[]).includes(value)
    ? next()
    : res
        .status(400)
        .json({ message: `locale must be one of: ${LOCALES.join(", ")}` })
);

const REVIEW_STATUSES = [
  "fact_check",
  "theology_review",
  "waiting_approval",
] as const;
type ReviewStatus = (typeof REVIEW_STATUSES)[number];

const STAGE = {
  fact_check: { label: "Fact-check", approve: "Pass fact-check" },
  theology_review: {
    label: "Theological review",
    approve: "Pass theological review",
  },
  waiting_approval: {
    label: "Waiting for approval",
    approve: "Approve (go live)",
  },
} as const;

type Me = { id: string; email?: string; roles: Role[] };

/* the review stages this person is allowed to act on */
const actionableStatuses = (roles: Role[]) =>
  REVIEW_STATUSES.filter((s) => {
    const need = permissionToAdvance(s, "en");
    return !!need && can(roles, need);
  });

const queueQuery = z
  .object({
    video_id: z.string().uuid().optional(),
    scope: z.literal("global").optional(), // UI text and other items that belong to no film
    locale: z.enum(LOCALES).optional(),
    status: z.enum(REVIEW_STATUSES).optional(),
    after: z.string().uuid().optional(), // translation_id of the item you are looking at
  })
  .refine((q) => !!q.video_id !== (q.scope === "global"), {
    message: "Give exactly one of video_id or scope=global",
  });
type QueueQuery = z.infer<typeof queueQuery>;

const ROW =
  "id,item_id,locale,status,current_version_id,live_version_id," +
  "item:content_items!inner(id,type,video_id,anchor_ms,sort_order,created_at)";

/* film order: position in the film, then sort_order, then creation time */
const BIG = Number.MAX_SAFE_INTEGER;
const order = (a: any, b: any) =>
  (a.item.anchor_ms ?? BIG) - (b.item.anchor_ms ?? BIG) ||
  a.item.sort_order - b.item.sort_order ||
  String(a.item.created_at).localeCompare(String(b.item.created_at)) ||
  a.locale.localeCompare(b.locale) ||
  a.id.localeCompare(b.id);

const entryOf = (r: any, v: any, index: number) => ({
  index,
  translation_id: r.id,
  item_id: r.item_id,
  locale: r.locale,
  status: r.status,
  stage: STAGE[r.status as ReviewStatus].label,
  type: r.item.type,
  appears_at:
    r.item.anchor_ms == null ? null : formatTimecode(r.item.anchor_ms),
  title: titleOf(r.item.type, v?.data),
});

async function loadQueue(user: Me, q: QueueQuery) {
  const statuses = actionableStatuses(user.roles).filter(
    (s) => !q.status || s === q.status
  );
  if (!statuses.length)
    return {
      rows: [] as any[],
      versions: new Map<string, any>(),
      hiddenOwn: 0,
    };

  let query = supabaseAdmin
    .from("content_translations")
    .select(ROW)
    .in("status", statuses);
  query = q.video_id
    ? query.eq("item.video_id", q.video_id)
    : query.is("item.video_id", null);
  if (q.locale) query = query.eq("locale", q.locale);

  const { data, error } = await query;
  if (error) throw error;

  const all = (data ?? []) as any[];
  const versions = await versionsByIds(all.map((r) => r.current_version_id));
  // nobody reviews their own work, so those items are left out
  const rows = all
    .filter((r) => versions.get(r.current_version_id)?.created_by !== user.id)
    .sort(order);
  return { rows, versions, hiddenOwn: all.length - rows.length };
}

/* everything the review screen needs for one item in one language */
async function reviewCard(
  user: Me,
  itemId: string,
  locale: string,
  position: { index: number; total: number } | null
) {
  const { data: item, error } = await supabaseAdmin
    .from("content_items")
    .select("*, card:cards(*)")
    .eq("id", itemId)
    .maybeSingle();
  if (error) throw error;
  if (!item) return null;

  const { data: all } = await supabaseAdmin
    .from("content_translations")
    .select("*")
    .eq("item_id", itemId);
  const translations = (all ?? []) as any[];
  const t = translations.find((x) => x.locale === locale);
  if (!t) return null;

  const liveId =
    t.live_version_id && t.live_version_id !== t.current_version_id
      ? t.live_version_id
      : null;
  const english =
    locale !== "en" ? translations.find((x) => x.locale === "en") : null;

  const [versions, links, history, film] = await Promise.all([
    versionsByIds([t.current_version_id, liveId, english?.current_version_id]),
    supabaseAdmin
      .from("content_links")
      .select("to_id,kind")
      .eq("from_id", itemId),
    supabaseAdmin
      .from("audit_log")
      .select("at,actor_email,action,summary,after")
      .eq("entity_type", "content_translation")
      .eq("entity_id", t.id)
      .order("at", { ascending: false })
      .limit(10),
    item.video_id
      ? supabaseAdmin
          .from("videos")
          .select("id,title,media_asset_id")
          .eq("id", item.video_id)
          .maybeSingle()
      : Promise.resolve({ data: null as any }),
  ]);

  const current = versions.get(t.current_version_id);
  const live = liveId ? versions.get(liveId) : null;
  const en = english?.current_version_id
    ? versions.get(english.current_version_id)
    : null;

  const { data: author } = current?.created_by
    ? await supabaseAdmin
        .from("profiles")
        .select("email,full_name")
        .eq("id", current.created_by)
        .maybeSingle()
    : { data: null };

  /* the film frame at the item's timestamp */
  let frame: Record<string, unknown> | null = null;
  if (item.video_id) {
    if (item.anchor_ms == null) {
      frame = {
        available: false,
        reason: "This card has no placement in the film yet",
      };
    } else {
      const f = await signedFrameUrl(
        film.data?.media_asset_id,
        item.anchor_ms / 1000
      );
      frame = f.ok
        ? {
            available: true,
            time_seconds: f.time_seconds,
            time: formatTimecode(item.anchor_ms),
            url: f.url,
            expires_in: f.expires_in,
          }
        : { available: false, reason: f.reason };
    }
  }

  /* what this person may do right now */
  const reviewable = (REVIEW_STATUSES as readonly string[]).includes(t.status);
  const need = reviewable ? permissionToAdvance(t.status, locale) : null;
  const permitted = reviewable && !!need && can(user.roles, need);
  const mine = !!current?.created_by && current.created_by === user.id;

  const whyNot = !reviewable
    ? t.status === "live"
      ? "Already live"
      : "This item is not waiting for review"
    : !permitted
    ? "Your role cannot act at this stage"
    : null;

  return {
    position,
    film: film.data ? { id: film.data.id, title: film.data.title } : null,
    item: { ...presentItem(item), title: titleOf(item.type, current?.data) },
    translation_id: t.id,
    locale,
    status: t.status,
    state: translationState(t),
    stage: reviewable ? STAGE[t.status as ReviewStatus].label : null,
    version_no: current?.version_no ?? null,
    origin: current?.origin ?? null,
    note: current?.note ?? null,
    author: author
      ? { email: (author as any).email, name: (author as any).full_name }
      : null,
    waiting_since: history.data?.[0]?.at ?? null,
    data: current?.data ?? null,
    live_version: live
      ? { version_no: live.version_no, data: live.data }
      : null,
    english: en ? { version_no: en.version_no, data: en.data } : null,
    frame,
    links: links.data ?? [],
    available_locales: translations.map((x) => ({
      locale: x.locale,
      status: x.status,
      state: translationState(x),
    })),
    all_locales: LOCALES,
    actions: {
      approve: {
        key: "A",
        label: reviewable ? STAGE[t.status as ReviewStatus].approve : "Approve",
        allowed: permitted && !mine,
        reason:
          whyNot ??
          (mine
            ? "You wrote the latest version, so someone else must review it"
            : null),
      },
      request_change: {
        key: "C",
        label: "Request change",
        allowed: permitted,
        note_required: true,
        reason: whyNot,
      },
    },
    history: history.data ?? [],
  };
}

/* the next item after a given one (or the first), plus queue counters */
async function nextCard(user: Me, q: QueueQuery, afterTranslationId?: string) {
  const { rows, versions, hiddenOwn } = await loadQueue(user, q);

  let start = 0;
  if (afterTranslationId) {
    const { data: ref } = await supabaseAdmin
      .from("content_translations")
      .select(ROW)
      .eq("id", afterTranslationId)
      .maybeSingle();
    if (ref) {
      const idx = rows.findIndex((r) => order(r, ref) > 0);
      start = idx === -1 ? rows.length : idx;
    }
  }

  const counters = { total: rows.length, hidden_own: hiddenOwn };
  const row = rows[start];
  if (!row) {
    return {
      done: true,
      ...counters,
      restart_available: rows.length > 0,
      card: null,
    };
  }
  const card = await reviewCard(user, row.item_id, row.locale, {
    index: start + 1,
    total: rows.length,
  });
  return { done: false, ...counters, restart_available: false, card };
}

/* ---------- routes ---------- */

// which films have work waiting for me
router.get("/films", async (req: AuthRequest, res) => {
  const q = z
    .object({ locale: z.enum(LOCALES).optional() })
    .safeParse(req.query);
  if (!q.success) return res.status(400).json(q.error.flatten());

  const user = req.user!;
  const statuses = actionableStatuses(user.roles);
  if (!statuses.length) return res.json([]);

  let query = supabaseAdmin
    .from("content_translations")
    .select(ROW)
    .in("status", statuses);
  if (q.data.locale) query = query.eq("locale", q.data.locale);
  const { data, error } = await query;
  if (error) throw error;

  const rows = (data ?? []) as any[];
  const versions = await versionsByIds(rows.map((r) => r.current_version_id));

  type Group = {
    video_id: string | null;
    pending: number;
    hidden_own: number;
    by_status: Record<string, number>;
  };
  const groups = new Map<string, Group>();

  for (const r of rows) {
    const key = r.item.video_id ?? "global";
    const g: Group = groups.get(key) ?? {
      video_id: r.item.video_id,
      pending: 0,
      hidden_own: 0,
      by_status: {},
    };
    if (versions.get(r.current_version_id)?.created_by === user.id)
      g.hidden_own++;
    else {
      g.pending++;
      g.by_status[r.status] = (g.by_status[r.status] ?? 0) + 1;
    }
    groups.set(key, g);
  }

  const ids = [...groups.values()]
    .map((g) => g.video_id)
    .filter(Boolean) as string[];
  const titles = new Map<string, string>();
  if (ids.length) {
    const { data: vs } = await supabaseAdmin
      .from("videos")
      .select("id,title")
      .in("id", ids);
    (vs ?? []).forEach((v: any) => titles.set(v.id, v.title));
  }

  res.json(
    [...groups.values()]
      .filter((g) => g.pending > 0 || g.hidden_own > 0)
      .map((g) => ({
        ...g,
        scope: g.video_id ? "film" : "global",
        title: g.video_id
          ? titles.get(g.video_id) ?? null
          : "Global content (UI text and similar)",
      }))
      .sort((a, b) => (a.title ?? "").localeCompare(b.title ?? ""))
  );
});

// the whole queue as a list, in film order
router.get("/queue", async (req: AuthRequest, res) => {
  const q = queueQuery.safeParse(req.query);
  if (!q.success) return res.status(400).json(q.error.flatten());

  const { rows, versions, hiddenOwn } = await loadQueue(req.user!, q.data);
  res.json({
    total: rows.length,
    hidden_own: hiddenOwn,
    items: rows.map((r, i) =>
      entryOf(r, versions.get(r.current_version_id), i + 1)
    ),
  });
});

// one item at a time: the first one, or the one after ?after=<translation_id>
router.get("/next", async (req: AuthRequest, res) => {
  const q = queueQuery.safeParse(req.query);
  if (!q.success) return res.status(400).json(q.error.flatten());
  res.json(await nextCard(req.user!, q.data, q.data.after));
});

// view any item in any language (this is the language switch); read-only unless actions.allowed
router.get("/items/:id", async (req: AuthRequest, res) => {
  const q = z
    .object({ locale: z.enum(LOCALES).default("en") })
    .safeParse(req.query);
  if (!q.success) return res.status(400).json(q.error.flatten());

  const card = await reviewCard(req.user!, req.params.id, q.data.locale, null);
  if (!card)
    return res.status(404).json({ message: "Item or language not found" });
  res.json(card);
});

/* Approve (A) and Request Change (C) */
async function decide(
  action: "advance" | "request_change",
  req: AuthRequest,
  res: Response
) {
  const body = z
    .object({
      note: z.string().max(1000).optional(),
      include_next: z.boolean().optional(),
    })
    .safeParse(req.body ?? {});
  if (!body.success) return res.status(400).json(body.error.flatten());

  const user = req.user!;
  // remember where this item sits before the decision changes its status
  const { data: t } = await supabaseAdmin
    .from("content_translations")
    .select(ROW)
    .eq("item_id", req.params.id)
    .eq("locale", req.params.locale)
    .maybeSingle();
  if (!t) return res.status(404).json({ message: "Translation not found" });
  const row = t as any;

  const out = await performTransition(action, {
    itemId: req.params.id,
    locale: req.params.locale,
    user,
    note: body.data.note,
  });
  if (!out.ok) return res.status(out.status).json(out.body);
  res.locals.audited = true;

  const queue = {
    ...(row.item.video_id
      ? { video_id: row.item.video_id }
      : { scope: "global" }),
    locale: row.locale,
  } as QueueQuery;
  const next =
    body.data.include_next === false
      ? null
      : await nextCard(user, queue, row.id);

  res.json({
    decision: action === "advance" ? "approved" : "change_requested",
    ...out.result,
    next,
  });
}

router.post("/items/:id/:locale/approve", (req: AuthRequest, res) =>
  decide("advance", req, res)
);
router.post("/items/:id/:locale/request-change", (req: AuthRequest, res) =>
  decide("request_change", req, res)
);

export default router;
