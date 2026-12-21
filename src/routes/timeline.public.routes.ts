import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../middleware/auth";
import { LOCALES } from "../services/content.service";
import { SLUG_RE, UUID_RE, findFilm } from "../services/film.service";
import { buildTimeline } from "../services/timeline.service";
import { Request, Response } from "express";
import { supabaseAdmin } from "../config/supabase";
import { uuidParam } from "../middleware/validate";
import {
  cardReferences,
  liveCards,
  sceneCardIds,
} from "../services/cardRefs.service";

const router = Router();
router.param("id", (_req, res, next, value) =>
  UUID_RE.test(value) || SLUG_RE.test(value)
    ? next()
    : res.status(400).json({ message: "Invalid id or slug" })
);

router.param("sceneId", uuidParam);
router.param("cardId", uuidParam);

// the paused panel, hotspots and scene list for one film and language
router.get("/films/:id/timeline", requireAuth, async (req, res) => {
  const q = z
    .object({ locale: z.enum(LOCALES).default("en") })
    .safeParse(req.query);
  if (!q.success) return res.status(400).json(q.error.flatten());

  const film = await findFilm(req.params.id, { visibleOnly: true });
  if (!film) return res.status(404).json({ message: "Film not found" });
  if (film.release_status !== "released")
    return res.status(409).json({ message: "The film is not released yet" });

  res.set("Cache-Control", "private, max-age=30");
  res.json(await buildTimeline(film, q.data.locale, "live"));
});

async function releasedFilm(req: Request, res: Response) {
  const q = z
    .object({ locale: z.enum(LOCALES).default("en") })
    .safeParse(req.query);
  if (!q.success) {
    res.status(400).json(q.error.flatten());
    return null;
  }
  const film = await findFilm(String(req.params.id), { visibleOnly: true });
  if (!film || film.release_status !== "released") {
    res.status(404).json({ message: "Film not found" });
    return null;
  }
  return { film, locale: q.data.locale };
}

router.get(
  "/films/:id/scenes/:sceneId/cards",
  requireAuth,
  async (req, res) => {
    const ctx = await releasedFilm(req, res);
    if (!ctx) return;

    const { data: scene, error } = await supabaseAdmin
      .from("scenes")
      .select("id,start_ms,end_ms")
      .eq("id", req.params.sceneId)
      .eq("video_id", ctx.film.id)
      .maybeSingle();
    if (error) throw error;
    if (!scene) return res.status(404).json({ message: "Scene not found" });

    const ids = await sceneCardIds(ctx.film.id, scene);
    res.json({
      scene_id: scene.id,
      cards: await liveCards(ids, ctx.film.id, ctx.locale),
    });
  }
);

router.get(
  "/films/:id/cards/:cardId/references",
  requireAuth,
  async (req, res) => {
    const ctx = await releasedFilm(req, res);
    if (!ctx) return;

    const cardId = String(req.params.cardId);
    const [card] = await liveCards([cardId], ctx.film.id, ctx.locale);
    if (!card) return res.status(404).json({ message: "Card not found" });

    const refs = await cardReferences(cardId);
    const cards = await liveCards([...refs.keys()], ctx.film.id, ctx.locale);
    res.json({
      card,
      references: cards.map((c) => {
        const r = refs.get(c.id)!;
        return {
          ...c,
          kinds: [...r.kinds],
          direction: r.dirs.size === 2 ? "both" : [...r.dirs][0],
        };
      }),
    });
  }
);

export default router;
