import { Request, Response, NextFunction } from "express";
import { supabaseAdmin } from "../config/supabase";

export type Role = "user" | "admin";

// export interface AuthRequest extends Request {
//   user?: { id: string; email?: string; role: Role };
// }
export interface AuthRequest<P = Record<string, string>> extends Request<P> {
  user?: { id: string; email?: string; role: Role };
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
) => {
  const header = req.headers.authorization;
  const token = header?.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) return res.status(401).json({ message: "No token" });

  const { data, error } = await supabaseAdmin.auth.getUser(token);
  if (error || !data.user)
    return res.status(401).json({ message: "Invalid token" });

  const { data: profile, error: profileError } = await supabaseAdmin
    .from("profiles")
    .select("role")
    .eq("id", data.user.id)
    .maybeSingle();

  if (profileError) {
    console.error("Profile lookup failed:", profileError);
    return res.status(500).json({ message: "Could not load profile" });
  }
  if (!profile) return res.status(403).json({ message: "Profile not found" });

  req.user = { id: data.user.id, email: data.user.email, role: profile.role };
  next();
};

export const requireAdmin = (
  req: AuthRequest,
  res: Response,
  next: NextFunction
) => {
  if (req.user?.role !== "admin")
    return res.status(403).json({ message: "Admins only" });
  next();
};
