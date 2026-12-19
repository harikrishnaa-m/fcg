import { Router } from "express";
import { z } from "zod";
import { anonClient } from "../config/supabase";
import { requireAuth, AuthRequest } from "../middleware/auth";
import { permissionsFor } from "../services/permissions";
const router = Router();

const creds = z.object({
  email: z.string().email(),
  password: z.string().min(8),
});

router.post("/register", async (req, res) => {
  const parsed = creds
    .extend({ full_name: z.string().optional() })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json(parsed.error.flatten());
  const { email, password, full_name } = parsed.data;

  const { data, error } = await anonClient().auth.signUp({
    email,
    password,
    options: { data: { full_name } },
  });
  if (error) return res.status(400).json({ message: error.message });
  res.status(201).json({
    id: data.user?.id,
    email: data.user?.email,
    confirmation_required: !data.session,
  });
});

router.post("/login", async (req, res) => {
  const parsed = creds.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(parsed.error.flatten());

  const { data, error } = await anonClient().auth.signInWithPassword(
    parsed.data
  );
  if (error) return res.status(401).json({ message: error.message });
  res.json({
    access_token: data.session.access_token,
    refresh_token: data.session.refresh_token,
  });
});

router.post("/refresh", async (req, res) => {
  const parsed = z
    .object({ refresh_token: z.string().min(1) })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json(parsed.error.flatten());

  const { data, error } = await anonClient().auth.refreshSession({
    refresh_token: parsed.data.refresh_token,
  });
  if (error || !data.session)
    return res.status(401).json({ message: "Invalid refresh token" });

  res.json({
    access_token: data.session.access_token,
    refresh_token: data.session.refresh_token,
  });
});

// router.get("/me", requireAuth, (req: AuthRequest, res) => res.json(req.user));
router.get("/me", requireAuth, (req: AuthRequest, res) =>
  res.json({ ...req.user, permissions: permissionsFor(req.user!.roles) })
);

export default router;
