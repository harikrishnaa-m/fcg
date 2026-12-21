import { Router } from "express";
import { z } from "zod";
import { rateLimit } from "express-rate-limit";
import { supabaseAdmin } from "../../config/supabase";
import { env } from "../../config/env";
import { AuthRequest, requirePermission } from "../../middleware/auth";
import { uuidParam } from "../../middleware/validate";
import { audit } from "../../services/audit";
import {
  ContentType,
  LOCALES,
  buildData,
  sendRpcError,
} from "../../services/content.service";
import { enrichScripture } from "../../services/bible.service";
import {
  getTranslator,
  planTranslation,
  translateAll,
} from "../../services/mt.service";
import { fetchLines } from "../../services/subtitles.service";

const router = Router();
router.param("id", uuidParam);
router.param("videoId", uuidParam);
router.param("locale", (_req, res, next, value) =>
  (LOCALES as readonly string[]).includes(value)
    ? next()
    : res
        .status(400)
        .json({ message: `locale must be one of: ${LOCALES.join(", ")}` })
);

// provider calls cost money, so each person gets 20 requests per 10 minutes
const mtLimit = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: any) => req.user?.id ?? "anonymous",
  message: {
    message:
      "Too many machine translation requests. Try again in a few minutes.",
  },
});

const one = (d: any) => (Array.isArray(d) ? d[0] : d);

const translationOf = async (itemId: string, locale: string) =>
  (
    await supabaseAdmin
      .from("content_translations")
      .select("*")
      .eq("item_id", itemId)
      .eq("locale", locale)
      .maybeSingle()
  ).data;

const versionOf = async (id: string) =>
  (
    await supabaseAdmin
      .from("content_versions")
      .select("*")
      .eq("id", id)
      .maybeSingle()
  ).data;

router.get("/mt/status", (_req, res) => {
  res.json({
    provider: env.MT_PROVIDER,
    configured: !!getTranslator(),
    languages: LOCALES,
  });
});

/* ---------- cards, articles and the rest: a machine DRAFT in another language ---------- */

router.post(
  "/content/:id/translations/:locale/machine",
  requirePermission("content:translate"),
  mtLimit,
  async (req: AuthRequest, res) => {
    const to = req.params.locale;
    if (to === "en")
      return res
        .status(400)
        .json({
          message:
            "English is the source language and cannot be machine translated",
        });

    const translator = getTranslator();
    if (!translator)
      return res
        .status(503)
        .json({ message: "Machine translation is not configured" });

    const body = z
      .object({ overwrite: z.boolean().optional() })
      .safeParse(req.body ?? {});
    if (!body.success) return res.status(400).json(body.error.flatten());

    const { data: item } = await supabaseAdmin
      .from("content_items")
      .select("id,type")
      .eq("id", req.params.id)
      .maybeSingle();
    if (!item) return res.status(404).json({ message: "Not found" });

    const english = await translationOf(item.id, "en");
    const enVersion = english?.current_version_id
      ? await versionOf(english.current_version_id)
      : null;
    if (!enVersion)
      return res
        .status(409)
        .json({ message: "Write the English wording first" });

    const existing = await translationOf(item.id, to);
    const current = existing?.current_version_id
      ? await versionOf(existing.current_version_id)
      : null;
    if (current && current.origin === "human" && !body.data.overwrite)
      return res.status(409).json({
        message:
          "A person has already written this translation. Send overwrite: true to replace the working draft. The live version is not affected.",
      });

    const plan = planTranslation(item.type as ContentType, enVersion.data);
    if (!plan.units.length)
      return res.status(400).json({ message: "There is no text to translate" });
    if (plan.chars > 40000)
      return res
        .status(413)
        .json({
          message:
            "There is too much text for one request (limit 40,000 characters)",
        });

    let translated: string[];
    try {
      translated = await translateAll(
        translator,
        plan.units,
        "en",
        to,
        "content"
      );
    } catch (e) {
      console.error("Machine translation failed:", (e as Error).message);
      return res
        .status(502)
        .json({
          message:
            "The translation provider failed. Check the provider settings and try again.",
        });
    }

    const built = buildData(
      item.type as ContentType,
      null,
      plan.apply(translated)
    );
    if (!built.ok)
      return res
        .status(422)
        .json({
          message: "The provider returned text that could not be used",
          details: built.error,
        });

    // scripture passages come from the licensed text of THIS language, never from the machine
    const scripture = await enrichScripture(built.data, to);

    const { data, error } = await supabaseAdmin.rpc("content_save_version", {
      p_item_id: item.id,
      p_locale: to,
      p_data: scripture.data,
      p_origin: "machine",
      p_note: `Machine translation (${translator.name})`,
      p_actor_id: req.user!.id,
      p_actor_email: req.user!.email ?? null,
      p_actor_roles: req.user!.roles,
    });
    if (error) return sendRpcError(res, error);

    const row = one(data);
    await audit(req, {
      action: "mt.content.translate",
      entityType: "content_translation",
      entityId: row.id,
      summary: `Machine translated to ${to} with ${translator.name}`,
      after: {
        provider: translator.name,
        characters: plan.chars,
        units: plan.units.length,
      },
    });
    res.status(201).json({
      status: row.status,
      origin: "machine",
      provider: translator.name,
      characters: plan.chars,
      scripture: scripture.report,
      message:
        "Saved as a machine draft. A person must review it before it can be submitted.",
    });
  }
);

// a person confirms the machine draft is good as it is (saved as a new human version)
router.post(
  "/content/:id/translations/:locale/confirm-machine",
  requirePermission("content:translate"),
  async (req: AuthRequest, res) => {
    const t = await translationOf(req.params.id, req.params.locale);
    const current = t?.current_version_id
      ? await versionOf(t.current_version_id)
      : null;
    if (!t || !current)
      return res.status(404).json({ message: "Translation not found" });
    if (current.origin !== "machine")
      return res
        .status(409)
        .json({
          message: "This version was already written or confirmed by a person",
        });

    const { data, error } = await supabaseAdmin.rpc("content_save_version", {
      p_item_id: t.item_id,
      p_locale: t.locale,
      p_data: current.data,
      p_origin: "human",
      p_note: "Reviewed machine draft",
      p_actor_id: req.user!.id,
      p_actor_email: req.user!.email ?? null,
      p_actor_roles: req.user!.roles,
    });
    if (error) return sendRpcError(res, error);
    res.locals.audited = true;
    res.json({ status: one(data).status, origin: "human" });
  }
);

/* ---------- subtitles: machine lines that a person must review ---------- */

router.post(
  "/videos/:videoId/subtitles/:locale/machine",
  requirePermission("subtitle:translate"),
  mtLimit,
  async (req: AuthRequest, res) => {
    const to = req.params.locale;
    if (to === "en")
      return res
        .status(423)
        .json({
          message: "English subtitles are locked and are the source language",
        });

    const translator = getTranslator();
    if (!translator)
      return res
        .status(503)
        .json({ message: "Machine translation is not configured" });

    const body = z
      .object({
        line_nos: z.array(z.number().int().min(1)).max(500).optional(),
        include_machine: z.boolean().optional(),
      })
      .safeParse(req.body ?? {});
    if (!body.success) return res.status(400).json(body.error.flatten());

    const { data: film } = await supabaseAdmin
      .from("videos")
      .select("id")
      .eq("id", req.params.videoId)
      .maybeSingle();
    if (!film) return res.status(404).json({ message: "Film not found" });

    const { data: enTrack } = await supabaseAdmin
      .from("subtitle_tracks")
      .select("id")
      .eq("video_id", film.id)
      .eq("locale", "en")
      .maybeSingle();
    const english = enTrack ? await fetchLines(enTrack.id) : [];
    if (!english.length)
      return res
        .status(409)
        .json({ message: "Import the English subtitles first" });

    const made = await supabaseAdmin
      .from("subtitle_tracks")
      .upsert(
        { video_id: film.id, locale: to, created_by: req.user!.id },
        { onConflict: "video_id,locale", ignoreDuplicates: true }
      );
    if (made.error) throw made.error;
    const { data: track } = await supabaseAdmin
      .from("subtitle_tracks")
      .select("id")
      .eq("video_id", film.id)
      .eq("locale", to)
      .single();

    const existing = new Map(
      (await fetchLines(track!.id)).map((l: any) => [l.line_no, l])
    );
    const wanted = body.data.line_nos ? new Set(body.data.line_nos) : null;

    // lines a person wrote or confirmed are never touched
    const candidates = english.filter((l: any) => {
      if (wanted && !wanted.has(l.line_no)) return false;
      const have: any = existing.get(l.line_no);
      return (
        !have ||
        (body.data.include_machine &&
          have.origin === "machine" &&
          !have.reviewed)
      );
    });
    if (!candidates.length)
      return res.json({
        translated: 0,
        remaining: 0,
        message: "There are no lines to machine translate",
      });

    const batch = candidates.slice(0, 500);
    let out: string[];
    try {
      out = await translateAll(
        translator,
        batch.map((l: any) => l.text),
        "en",
        to,
        "subtitles"
      );
    } catch (e) {
      console.error("Machine translation failed:", (e as Error).message);
      return res
        .status(502)
        .json({
          message:
            "The translation provider failed. Check the provider settings and try again.",
        });
    }

    const me = req.user!.id;
    const { error } = await supabaseAdmin.from("subtitle_lines").upsert(
      batch.map((l: any, i: number) => ({
        track_id: track!.id,
        line_no: l.line_no,
        text: out[i].trim().slice(0, 1000) || l.text,
        origin: "machine",
        reviewed: false,
        reviewed_by: null,
        source_text: l.text,
        updated_by: me,
      })),
      { onConflict: "track_id,line_no" }
    );
    if (error) return res.status(400).json({ message: error.message });
    await supabaseAdmin
      .from("subtitle_tracks")
      .update({ dirty: true })
      .eq("id", track!.id);

    await audit(req, {
      action: "mt.subtitles.translate",
      entityType: "subtitle_track",
      entityId: track!.id,
      filmId: film.id,
      summary: `Machine translated ${batch.length} ${to} subtitle lines with ${translator.name}`,
      after: {
        provider: translator.name,
        lines: batch.length,
        characters: batch.reduce((n: number, l: any) => n + l.text.length, 0),
      },
    });
    res.json({
      translated: batch.length,
      remaining: candidates.length - batch.length,
      provider: translator.name,
      message:
        "Saved as machine lines. A person must review them (confirm or edit) before publishing.",
    });
  }
);

export default router;
