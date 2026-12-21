import { Router, Response } from "express";
import { z } from "zod";
import { supabaseAdmin } from "../../config/supabase";
import { AuthRequest, requirePermission } from "../../middleware/auth";
import { uuidParam } from "../../middleware/validate";
import { can, Permission } from "../../services/permissions";
import { LOCALES } from "../../services/content.service";
import { sceneView } from "../../services/film.service";
import { timeInput } from "../../utils/time24";
import { refreshResolved } from "../../services/timeline.service";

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

const title = z.string().trim().min(1).max(200);

async function checkRange(
  res: Response,
  videoId: string,
  start: number,
  end: number,
  selfId?: string
) {
  if (end <= start) {
    res.status(400).json({ message: "A scene must end after it starts" });
    return false;
  }

  const { data: film } = await supabaseAdmin
    .from("videos")
    .select("runtime_ms")
    .eq("id", videoId)
    .maybeSingle();
  if (film?.runtime_ms && end > film.runtime_ms) {
    res.status(400).json({
      message: `The scene ends after the end of the film (${film.runtime_ms} ms)`,
    });
    return false;
  }

  let q = supabaseAdmin
    .from("scenes")
    .select("id,start_ms,end_ms")
    .eq("video_id", videoId)
    .lt("start_ms", end)
    .gt("end_ms", start);
  if (selfId) q = q.neq("id", selfId);
  const { data: clash } = await q;
  if (clash?.length) {
    res
      .status(409)
      .json({ message: "This scene overlaps another scene", conflicts: clash });
    return false;
  }
  return true;
}

const titlePermissions = (locale: string): Permission[] =>
  locale === "en"
    ? ["film:write", "content:write"]
    : ["film:write", "content:translate"];

router.get("/videos/:videoId/scenes", async (req, res) => {
  const { data, error } = await supabaseAdmin
    .from("scenes")
    .select("id,start_ms,end_ms,titles:scene_translations(locale,title)")
    .eq("video_id", req.params.videoId)
    .order("start_ms");
  if (error) throw error;
  res.json(
    (data ?? []).map((s: any, i: number) => ({
      ...sceneView(s, i, "en"),
      titles: s.titles,
    }))
  );
});

router.post(
  "/videos/:videoId/scenes",
  requirePermission("film:write"),
  async (req: AuthRequest, res) => {
    const body = z
      .object({ start: timeInput, end: timeInput, title: title.optional() })
      .safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());

    const { data: film } = await supabaseAdmin
      .from("videos")
      .select("id")
      .eq("id", req.params.videoId)
      .maybeSingle();
    if (!film) return res.status(404).json({ message: "Film not found" });
    if (!(await checkRange(res, film.id, body.data.start, body.data.end)))
      return;

    const { data: scene, error } = await supabaseAdmin
      .from("scenes")
      .insert({
        video_id: film.id,
        start_ms: body.data.start,
        end_ms: body.data.end,
        created_by: req.user!.id,
      })
      .select()
      .single();
    if (error) return res.status(400).json({ message: error.message });

    if (body.data.title) {
      await supabaseAdmin
        .from("scene_translations")
        .insert({ scene_id: scene.id, locale: "en", title: body.data.title });
    }
    res.status(201).json(
      sceneView(
        {
          ...scene,
          titles: body.data.title
            ? [{ locale: "en", title: body.data.title }]
            : [],
        },
        0,
        "en"
      )
    );
  }
);

router.patch(
  "/scenes/:id",
  requirePermission("film:write"),
  async (req, res) => {
    const body = z
      .object({ start: timeInput.optional(), end: timeInput.optional() })
      .safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    if (body.data.start === undefined && body.data.end === undefined)
      return res.status(400).json({ message: "Send start, end or both" });

    const { data: scene } = await supabaseAdmin
      .from("scenes")
      .select("*")
      .eq("id", req.params.id)
      .maybeSingle();
    if (!scene) return res.status(404).json({ message: "Scene not found" });

    const start = body.data.start ?? scene.start_ms;
    const end = body.data.end ?? scene.end_ms;
    if (!(await checkRange(res, scene.video_id, start, end, scene.id))) return;

    const { data, error } = await supabaseAdmin
      .from("scenes")
      .update({ start_ms: start, end_ms: end })
      .eq("id", scene.id)
      .select()
      .single();
    if (error) return res.status(400).json({ message: error.message });
    // res.json(sceneView({ ...data, titles: [] }, 0, "en"));
    const placements = await refreshResolved(scene.video_id);
    res.json({
      ...sceneView({ ...data, titles: [] }, 0, "en"),
      placements_refreshed: placements,
    });
  }
);

router.delete(
  "/scenes/:id",
  requirePermission("film:write"),
  async (req, res) => {
    const { error } = await supabaseAdmin
      .from("scenes")
      .delete()
      .eq("id", req.params.id);
    if (error) {
      if (error.code === "23503")
        return res.status(409).json({
          message:
            "Placements are anchored to this scene. Move or delete them first.",
        });
      return res.status(400).json({ message: error.message });
    }
    res.status(204).send();
  }
);

router.put(
  "/scenes/:id/translations/:locale",
  async (req: AuthRequest, res) => {
    const allowed = titlePermissions(req.params.locale);
    if (!allowed.some((p) => can(req.user!.roles, p)))
      return res
        .status(403)
        .json({ message: `Requires one of: ${allowed.join(", ")}` });

    const body = z.object({ title }).safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());

    const { data: scene } = await supabaseAdmin
      .from("scenes")
      .select("id")
      .eq("id", req.params.id)
      .maybeSingle();
    if (!scene) return res.status(404).json({ message: "Scene not found" });

    const { data, error } = await supabaseAdmin
      .from("scene_translations")
      .upsert(
        {
          scene_id: scene.id,
          locale: req.params.locale,
          title: body.data.title,
        },
        { onConflict: "scene_id,locale" }
      )
      .select()
      .single();
    if (error) return res.status(400).json({ message: error.message });
    res.json(data);
  }
);

router.delete(
  "/scenes/:id/translations/:locale",
  requirePermission("film:write"),
  async (req, res) => {
    const { error } = await supabaseAdmin
      .from("scene_translations")
      .delete()
      .eq("scene_id", req.params.id)
      .eq("locale", req.params.locale);
    if (error) return res.status(400).json({ message: error.message });
    res.status(204).send();
  }
);

router.get("/episodes/:id/film", async (req, res) => {
  const { data, error } = await supabaseAdmin
    .from("episodes")
    .select("id,title,video_id")
    .eq("id", req.params.id)
    .maybeSingle();
  if (error) throw error;
  if (!data) return res.status(404).json({ message: "Episode not found" });
  res.json({ episode_id: data.id, film_id: data.video_id, title: data.title });
});

export default router;
