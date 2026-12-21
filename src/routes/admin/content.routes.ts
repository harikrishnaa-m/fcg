import { Router, Response } from "express";
import { z } from "zod";
import { supabaseAdmin } from "../../config/supabase";
import { AuthRequest, requirePermission } from "../../middleware/auth";
import { HttpError } from "../../middleware/error";
import { uuidParam } from "../../middleware/validate";
import { can, Permission } from "../../services/permissions";
import { audit } from "../../services/audit";
import { paging } from "../../utils/paging";
// import { parseTimestamp } from "../../utils/time";
import {
  CONTENT_TYPES,
  LOCALES,
  LINK_KINDS,
  CARD_KINDS,
  STATUSES,
  ContentType,
  buildData,
  sameData,
  titleOf,
  readinessProblems,
  permissionToAdvance,
  translationState,
  sendRpcError,
  versionsByIds,
  presentItem,
} from "../../services/content.service";

import { enrichScripture } from "../../services/bible.service";
import { performTransition, TransitionAction } from "../../services/workflow";
import { timeInput } from "../../utils/time24";

const router = Router();
router.param("id", uuidParam);
router.param("locale", (_req, res, next, value) =>
  (LOCALES as readonly string[]).includes(value)
    ? next()
    : res
        .status(400)
        .json({ message: `locale must be one of: ${LOCALES.join(", ")}` })
);
router.param("n", (_req, res, next, value) =>
  /^\d{1,6}$/.test(value)
    ? next()
    : res.status(400).json({ message: "Invalid version number" })
);

/* ---------- schemas ---------- */
const uuid = z.string().uuid();
// const timestamp = z
//   .union([
//     z.number().min(0),
//     z.string().regex(/^\d{1,2}(:\d{2}){1,2}$/, "use mm:ss or h:mm:ss"),
//   ])
//   .transform(parseTimestamp);

const placement = z.object({
  kind: z.enum(CARD_KINDS),
  picture_url: z.string().url().nullable(),
  picture_label: z.string().max(100).nullable(),
  picture_zoom: z.enum(["cover", "contain"]),
  focus: z.object({
    x: z.number().min(0).max(100),
    y: z.number().min(0).max(100),
  }),
  // hotspot: z
  //   .object({ x: z.number().min(0).max(100), y: z.number().min(0).max(100) })
  //   .nullable(),
  // visible_seconds: z.number().int().min(1).max(600).nullable(),
});
const links = z
  .array(z.object({ to_id: uuid, kind: z.enum(LINK_KINDS) }))
  .max(50);

const itemFields = z.object({
  key: z
    .string()
    .regex(/^[a-z0-9][a-z0-9._-]*$/i)
    .max(120)
    .nullable(),

  sort_order: z.number().int().min(0).max(100000),
  meta: z.record(z.string(), z.unknown()),
  card: placement.partial(),
  scene_id: uuid.nullable(),
  appears_at: timeInput.nullable(),
  links,
});
const createSchema = itemFields.partial().extend({
  type: z.enum(CONTENT_TYPES),
  video_id: uuid.nullable().optional(),
});
const patchSchema = itemFields.partial();

/* ---------- helpers ---------- */
const one = (d: any) => (Array.isArray(d) ? d[0] : d);

async function getItem(id: string) {
  const { data, error } = await supabaseAdmin
    .from("content_items")
    .select("*, card:cards(*)")
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function loadTranslation(itemId: string, locale: string) {
  const { data, error } = await supabaseAdmin
    .from("content_translations")
    .select("*")
    .eq("item_id", itemId)
    .eq("locale", locale)
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function loadVersion(id: string | null | undefined) {
  if (!id) return null;
  const { data, error } = await supabaseAdmin
    .from("content_versions")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  return data;
}

const summarize = (t: any, v: any) => ({
  id: t.id,
  item_id: t.item_id,
  locale: t.locale,
  status: t.status,
  state: translationState(t),
  has_live: !!t.live_version_id,
  version_no: v?.version_no ?? null,
  origin: v?.origin ?? null,
  data: v?.data ?? null,
});

async function assertScene(
  videoId: string | null | undefined,
  sceneId: string
) {
  if (!videoId) throw new HttpError(400, "A scene needs a film");
  const { data } = await supabaseAdmin
    .from("scenes")
    .select("id")
    .eq("id", sceneId)
    .eq("video_id", videoId)
    .maybeSingle();
  if (!data)
    throw new HttpError(400, "That scene does not belong to this film");
}

function cardColumns(p: any) {
  const out: any = {};
  for (const k of ["kind", "picture_url", "picture_label", "picture_zoom"])
    if (p[k] !== undefined) out[k] = p[k];
  if (p.focus) {
    out.focus_x = p.focus.x;
    out.focus_y = p.focus.y;
  }
  // if (p.hotspot !== undefined) {
  //   out.hotspot_x = p.hotspot ? p.hotspot.x : null;
  //   out.hotspot_y = p.hotspot ? p.hotspot.y : null;
  // }
  // if (p.visible_seconds !== undefined) out.visible_seconds = p.visible_seconds;
  return out;
}

async function setLinks(item: any, list: { to_id: string; kind: string }[]) {
  const unique = [
    ...new Map(
      list
        .filter((l) => l.to_id !== item.id)
        .map((l) => [`${l.to_id}:${l.kind}`, l])
    ).values(),
  ];
  const ids = [...new Set(unique.map((l) => l.to_id))];
  if (ids.length) {
    const { data } = await supabaseAdmin
      .from("content_items")
      .select("id, video_id")
      .in("id", ids);
    if ((data?.length ?? 0) !== ids.length)
      throw new HttpError(400, "Every linked item must exist");
    if (
      item.video_id &&
      data!.some((d: any) => d.video_id && d.video_id !== item.video_id)
    )
      throw new HttpError(400, "Linked items must belong to the same film");
  }
  await supabaseAdmin.from("content_links").delete().eq("from_id", item.id);
  if (unique.length) {
    const { error } = await supabaseAdmin
      .from("content_links")
      .insert(
        unique.map((l) => ({ from_id: item.id, to_id: l.to_id, kind: l.kind }))
      );
    if (error) throw error;
  }
}

/* ---------- items ---------- */

router.get("/content", async (req, res) => {
  const q = z
    .object({
      type: z.enum(CONTENT_TYPES).optional(),
      video_id: uuid.optional(),
      status: z.enum(STATUSES).optional(),
      locale: z.enum(LOCALES).optional(),
    })
    .safeParse(req.query);
  if (!q.success) return res.status(400).json(q.error.flatten());

  const { page, limit, from } = paging(req.query);
  const v = q.data;
  const locale = v.locale ?? "en";

  let query = supabaseAdmin
    .from("content_items")
    .select(
      `*, card:cards(*), translations:content_translations${
        v.status ? "!inner" : ""
      }(id,locale,status,current_version_id,live_version_id)`,
      { count: "exact" }
    )
    .order("anchor_ms", { ascending: true, nullsFirst: false })
    .order("sort_order")
    .order("created_at")
    .range(from, from + limit - 1);
  if (v.type) query = query.eq("type", v.type);
  if (v.video_id) query = query.eq("video_id", v.video_id);
  if (v.status) query = query.eq("translations.status", v.status);

  const { data, error, count } = await query;
  if (error) throw error;
  const items = data ?? [];

  const shown = (i: any) =>
    i.translations.find((t: any) => t.locale === locale) ??
    i.translations.find((t: any) => t.locale === "en");
  const versions = await versionsByIds(
    items.map((i: any) => shown(i)?.current_version_id)
  );

  res.json({
    page,
    limit,
    total: count,
    items: items.map((i: any) => ({
      ...presentItem(i),
      title: titleOf(i.type, versions.get(shown(i)?.current_version_id)?.data),
      translations: i.translations.map((t: any) => ({
        locale: t.locale,
        status: t.status,
        state: translationState(t),
      })),
    })),
  });
});

router.post(
  "/content",
  requirePermission("content:write"),
  async (req: AuthRequest, res) => {
    const parsed = createSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json(parsed.error.flatten());
    const { type, appears_at, card, links: linkList, ...fields } = parsed.data;

    // if (type === "card") {
    //   if (!fields.video_id)
    //     return res.status(400).json({ message: "A card needs video_id" });
    //   if (appears_at == null)
    //     return res
    //       .status(400)
    //       .json({ message: "A card needs appears_at (its place in the film)" });
    //   if (!card?.kind)
    //     return res.status(400).json({ message: "A card needs card.kind" });
    // }
    if (type === "card") {
      if (!fields.video_id)
        return res.status(400).json({ message: "A card needs video_id" });
      if (!card?.kind)
        return res.status(400).json({ message: "A card needs card.kind" });
      if (appears_at != null)
        return res.status(400).json({
          message:
            "Cards are placed with POST /api/admin/videos/<filmId>/placements",
        });
    }
    if (type === "ui_text" && !fields.key)
      return res
        .status(400)
        .json({ message: "UI text needs a key, e.g. nav.home" });

    if (fields.scene_id) {
      if (type !== "group")
        return res
          .status(400)
          .json({ message: "Only group items can be attached to a scene" });
      await assertScene(fields.video_id, fields.scene_id);
    }

    const { data: item, error } = await supabaseAdmin
      .from("content_items")
      .insert({
        type,
        ...fields,
        anchor_ms: appears_at ?? null,
        created_by: req.user!.id,
      })
      .select()
      .single();
    if (error) return res.status(400).json({ message: error.message });

    if (type === "card") {
      const { error: cardError } = await supabaseAdmin
        .from("cards")
        .insert({ id: item.id, ...cardColumns(card!) });
      if (cardError) {
        await supabaseAdmin.from("content_items").delete().eq("id", item.id);
        return res.status(400).json({ message: cardError.message });
      }
    }
    if (linkList) await setLinks(item, linkList);

    await audit(req, {
      action: "content.create",
      entityType: "content_item",
      entityId: item.id,
      filmId: item.video_id,
      summary: `Created ${type}`,
      after: { type, key: item.key },
    });
    res.status(201).json(presentItem(await getItem(item.id)));
  }
);

router.get("/content/:id", async (req, res) => {
  const item = await getItem(req.params.id);
  if (!item) return res.status(404).json({ message: "Not found" });

  const [lnk, tr] = await Promise.all([
    supabaseAdmin
      .from("content_links")
      .select("to_id,kind")
      .eq("from_id", item.id),
    supabaseAdmin
      .from("content_translations")
      .select("id,locale,status,current_version_id,live_version_id")
      .eq("item_id", item.id),
  ]);
  res.json({
    ...presentItem(item),
    links: lnk.data ?? [],
    translations: (tr.data ?? []).map((t: any) => ({
      locale: t.locale,
      status: t.status,
      state: translationState(t),
    })),
  });
});

// placement and connections apply immediately and are not part of the wording review
router.patch(
  "/content/:id",
  requirePermission("content:write", "placement:edit"),
  async (req, res) => {
    const parsed = patchSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json(parsed.error.flatten());

    const item = await getItem(req.params.id);
    if (!item) return res.status(404).json({ message: "Not found" });

    const { appears_at, card, links: linkList, ...fields } = parsed.data;
    const cols: any = { ...fields };
    if (appears_at !== undefined) {
      if (item.type === "card")
        return res
          .status(400)
          .json({ message: "A card's position comes from its placements" });
      cols.anchor_ms = appears_at;
    }
    // if (item.type === "card" && cols.anchor_seconds === null)
    //   return res
    //     .status(400)
    //     .json({ message: "A card needs a position in the film" });
    if (item.type === "ui_text" && cols.key === null)
      return res.status(400).json({ message: "UI text needs a key" });

    if (cols.scene_id) {
      if (item.type !== "group")
        return res
          .status(400)
          .json({ message: "Only group items can be attached to a scene" });
      await assertScene(item.video_id, cols.scene_id);
    }

    if (Object.keys(cols).length) {
      const { error } = await supabaseAdmin
        .from("content_items")
        .update(cols)
        .eq("id", item.id);
      if (error) return res.status(400).json({ message: error.message });
    }
    if (card && item.type === "card") {
      const c = cardColumns(card);
      if (Object.keys(c).length) {
        const { error } = await supabaseAdmin
          .from("cards")
          .update(c)
          .eq("id", item.id);
        if (error) return res.status(400).json({ message: error.message });
      }
    }
    if (linkList) await setLinks(item, linkList);
    res.json(presentItem(await getItem(item.id)));
  }
);

router.delete(
  "/content/:id",
  requirePermission("content:delete"),
  async (req: AuthRequest, res) => {
    const item = await getItem(req.params.id);
    if (!item) return res.status(404).json({ message: "Not found" });
    const { error } = await supabaseAdmin
      .from("content_items")
      .delete()
      .eq("id", item.id);
    if (error) return res.status(400).json({ message: error.message });
    await audit(req, {
      action: "content.delete",
      entityType: "content_item",
      entityId: item.id,
      filmId: item.video_id,
      summary: `Deleted ${item.type}`,
      before: item,
    });
    res.status(204).send();
  }
);

/* ---------- wording: every save is a new version ---------- */

router.get("/content/:id/translations/:locale", async (req, res) => {
  const t = await loadTranslation(req.params.id, req.params.locale);
  if (!t)
    return res
      .status(404)
      .json({ message: "No translation for this language yet" });

  const [current, live, history] = await Promise.all([
    loadVersion(t.current_version_id),
    t.live_version_id && t.live_version_id !== t.current_version_id
      ? loadVersion(t.live_version_id)
      : null,
    supabaseAdmin
      .from("audit_log")
      .select("at,actor_email,action,summary,after")
      .eq("entity_type", "content_translation")
      .eq("entity_id", t.id)
      .order("at", { ascending: false })
      .limit(50),
  ]);
  res.json({
    ...summarize(t, current),
    live_version: t.live_version_id
      ? live
        ? { version_no: live.version_no, data: live.data }
        : "same as current"
      : null,
    history: history.data ?? [],
  });
});

router.put(
  "/content/:id/translations/:locale",
  async (req: AuthRequest, res) => {
    const need: Permission =
      req.params.locale === "en" ? "content:write" : "content:translate";
    if (!can(req.user!.roles, need))
      return res.status(403).json({ message: `Requires ${need}` });

    const body = z
      .object({
        data: z.record(z.string(), z.unknown()),
        note: z.string().max(500).optional(),
      })
      .safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());

    const item = await getItem(req.params.id);
    if (!item) return res.status(404).json({ message: "Not found" });

    const t = await loadTranslation(item.id, req.params.locale);
    const current = t?.current_version_id
      ? await loadVersion(t.current_version_id)
      : null;

    const built = buildData(
      item.type as ContentType,
      current?.data ?? null,
      body.data.data
    );
    if (!built.ok) return res.status(400).json(built.error);

    // scripture passages are filled from licensed Bible text, never typed by hand
    const scripture = await enrichScripture(built.data, req.params.locale);
    const finalData = scripture.data;

    // nothing changed, and not a machine draft that a person is confirming
    if (
      t &&
      current &&
      current.origin !== "machine" &&
      sameData(current.data, finalData)
    )
      return res.json({ unchanged: true, ...summarize(t, current) });

    const { data, error } = await supabaseAdmin.rpc("content_save_version", {
      p_item_id: item.id,
      p_locale: req.params.locale,
      p_data: finalData,
      p_origin: "human",
      p_note: body.data.note ?? null,
      p_actor_id: req.user!.id,
      p_actor_email: req.user!.email ?? null,
      p_actor_roles: req.user!.roles,
    });
    if (error) return sendRpcError(res, error);
    res.locals.audited = true;

    const row = one(data);
    res.status(201).json({
      ...summarize(row, await loadVersion(row.current_version_id)),
      scripture: scripture.report,
    });
  }
);

router.delete(
  "/content/:id/translations/:locale",
  requirePermission("content:delete"),
  async (req: AuthRequest, res) => {
    const t = await loadTranslation(req.params.id, req.params.locale);
    if (!t) return res.status(404).json({ message: "Translation not found" });
    // the circular version links must be cleared first
    await supabaseAdmin
      .from("content_translations")
      .update({ current_version_id: null, live_version_id: null })
      .eq("id", t.id);
    const { error } = await supabaseAdmin
      .from("content_translations")
      .delete()
      .eq("id", t.id);
    if (error) return res.status(400).json({ message: error.message });
    await audit(req, {
      action: "content.translation.delete",
      entityType: "content_translation",
      entityId: t.id,
      summary: `Deleted ${t.locale} translation`,
      before: { locale: t.locale, status: t.status },
    });
    res.status(204).send();
  }
);

/* ---------- version history ---------- */

router.get("/content/:id/translations/:locale/versions", async (req, res) => {
  const t = await loadTranslation(req.params.id, req.params.locale);
  if (!t) return res.status(404).json({ message: "Translation not found" });
  const { data, error } = await supabaseAdmin
    .from("content_versions")
    .select(
      "id,version_no,origin,note,created_at,author:profiles!created_by(email,full_name)"
    )
    .eq("translation_id", t.id)
    .order("version_no", { ascending: false });
  if (error) throw error;
  res.json(
    (data ?? []).map((v: any) => ({
      ...v,
      is_current: v.id === t.current_version_id,
      is_live: v.id === t.live_version_id,
    }))
  );
});

router.get(
  "/content/:id/translations/:locale/versions/:n",
  async (req, res) => {
    const t = await loadTranslation(req.params.id, req.params.locale);
    if (!t) return res.status(404).json({ message: "Translation not found" });
    const { data } = await supabaseAdmin
      .from("content_versions")
      .select("*")
      .eq("translation_id", t.id)
      .eq("version_no", Number(req.params.n))
      .maybeSingle();
    if (!data) return res.status(404).json({ message: "Version not found" });
    res.json(data);
  }
);

// restoring never rewrites history: it saves the old wording as a new version
router.post(
  "/content/:id/translations/:locale/versions/:n/restore",
  async (req: AuthRequest, res) => {
    const need: Permission =
      req.params.locale === "en" ? "content:write" : "content:translate";
    if (!can(req.user!.roles, need))
      return res.status(403).json({ message: `Requires ${need}` });

    const t = await loadTranslation(req.params.id, req.params.locale);
    if (!t) return res.status(404).json({ message: "Translation not found" });
    const { data: old } = await supabaseAdmin
      .from("content_versions")
      .select("*")
      .eq("translation_id", t.id)
      .eq("version_no", Number(req.params.n))
      .maybeSingle();
    if (!old) return res.status(404).json({ message: "Version not found" });

    const { data, error } = await supabaseAdmin.rpc("content_save_version", {
      p_item_id: t.item_id,
      p_locale: t.locale,
      p_data: old.data,
      p_origin: "human",
      p_note: `Restored from version ${old.version_no}`,
      p_actor_id: req.user!.id,
      p_actor_email: req.user!.email ?? null,
      p_actor_roles: req.user!.roles,
    });
    if (error) return sendRpcError(res, error);
    res.locals.audited = true;
    const row = one(data);
    res
      .status(201)
      .json(summarize(row, await loadVersion(row.current_version_id)));
  }
);

/* ---------- workflow: Draft → Fact-check → Theological review → Waiting for approval → Live ---------- */

// async function transition(
//   action: "advance" | "request_change" | "unpublish",
//   req: AuthRequest,
//   res: Response
// ) {
//   const body = z
//     .object({ note: z.string().max(1000).optional() })
//     .safeParse(req.body ?? {});
//   if (!body.success) return res.status(400).json(body.error.flatten());
//   if (action === "request_change" && !body.data.note?.trim())
//     return res
//       .status(400)
//       .json({ message: "A note explaining what must change is required" });

//   const t = await loadTranslation(req.params.id, req.params.locale);
//   if (!t) return res.status(404).json({ message: "Translation not found" });

//   let need: Permission | null;
//   if (action === "unpublish") need = "content:approve";
//   else if (action === "advance") need = permissionToAdvance(t.status, t.locale);
//   else
//     need =
//       t.status === "draft" ? null : permissionToAdvance(t.status, t.locale);
//   if (!need)
//     return res
//       .status(409)
//       .json({
//         message:
//           action === "advance"
//             ? "Already live"
//             : "There is nothing to send back from this stage",
//       });
//   if (!can(req.user!.roles, need))
//     return res
//       .status(403)
//       .json({
//         message: `Your role cannot do this at the "${t.status}" stage`,
//         required: need,
//       });

//   if (action === "advance" && t.status === "draft") {
//     const [{ data: item }, ver] = await Promise.all([
//       supabaseAdmin
//         .from("content_items")
//         .select("type")
//         .eq("id", t.item_id)
//         .single(),
//       loadVersion(t.current_version_id),
//     ]);
//     const problems = readinessProblems(item!.type as ContentType, ver?.data);
//     if (problems.length)
//       return res
//         .status(400)
//         .json({ message: "Not ready for review", problems });
//   }

//   const { data, error } = await supabaseAdmin.rpc("content_transition", {
//     p_translation_id: t.id,
//     p_action: action,
//     p_expected: t.status,
//     p_note: body.data.note ?? null,
//     p_actor_id: req.user!.id,
//     p_actor_email: req.user!.email ?? null,
//     p_actor_roles: req.user!.roles,
//   });
//   if (error) return sendRpcError(res, error);
//   res.locals.audited = true;

//   const row = one(data);
//   res.json({
//     status: row.status,
//     state: translationState(row),
//     has_live: !!row.live_version_id,
//   });
// }

async function transition(
  action: TransitionAction,
  req: AuthRequest,
  res: Response
) {
  const body = z
    .object({ note: z.string().max(1000).optional() })
    .safeParse(req.body ?? {});
  if (!body.success) return res.status(400).json(body.error.flatten());

  const out = await performTransition(action, {
    itemId: req.params.id,
    locale: req.params.locale,
    user: req.user!,
    note: body.data.note,
  });
  if (!out.ok) return res.status(out.status).json(out.body);

  res.locals.audited = true;
  res.json(out.result);
}

router.post(
  "/content/:id/translations/:locale/advance",
  (req: AuthRequest, res) => transition("advance", req, res)
);
router.post(
  "/content/:id/translations/:locale/request-change",
  (req: AuthRequest, res) => transition("request_change", req, res)
);
router.post(
  "/content/:id/translations/:locale/unpublish",
  (req: AuthRequest, res) => transition("unpublish", req, res)
);

export default router;
