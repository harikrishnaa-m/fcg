import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../middleware/auth";
import { LOCALES } from "../services/content.service";
import { SLUG_RE, UUID_RE, findFilm } from "../services/film.service";
import { buildTimeline } from "../services/timeline.service";

const router = Router();
router.param("id", (_req, res, next, value) =>
  UUID_RE.test(value) || SLUG_RE.test(value)
    ? next()
    : res.status(400).json({ message: "Invalid id or slug" })
);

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

export default router;
