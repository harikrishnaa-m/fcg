import { Router } from "express";
import { z } from "zod";
import { supabaseAdmin } from "../../config/supabase";
import { AuthRequest, requirePermission } from "../../middleware/auth";
import { uuidParam } from "../../middleware/validate";
import { ROLES, PRIVILEGED_ROLES, Role, can } from "../../services/permissions";
import { audit } from "../../services/audit";
import { paging } from "../../utils/paging";

const router = Router();
router.param("id", uuidParam);

/* list users, optionally filtered by role or search text */
router.get("/users", requirePermission("users:manage"), async (req, res) => {
  const { page, limit, from } = paging(req.query);
  let q = supabaseAdmin
    .from("profiles")
    .select("id,email,full_name,roles,created_at", { count: "exact" })
    .order("created_at", { ascending: false })
    .range(from, from + limit - 1);

  const role = z.enum(ROLES).safeParse(req.query.role);
  if (role.success) q = q.contains("roles", [role.data]);

  if (typeof req.query.search === "string") {
    const s = req.query.search
      .replace(/[%,()*]/g, "")
      .trim()
      .slice(0, 100);
    if (s) q = q.or(`email.ilike.%${s}%,full_name.ilike.%${s}%`);
  }

  const { data, error, count } = await q;
  if (error) throw error;
  res.json({ page, limit, total: count, items: data });
});

/* replace a user's roles */
router.patch(
  "/users/:id/roles",
  requirePermission("users:manage"),
  async (req: AuthRequest, res) => {
    const parsed = z
      .object({ roles: z.array(z.enum(ROLES)).max(ROLES.length) })
      .safeParse(req.body);
    if (!parsed.success) return res.status(400).json(parsed.error.flatten());

    const actor = req.user!;
    if (req.params.id === actor.id)
      return res
        .status(403)
        .json({
          message:
            "You cannot change your own roles. Ask another administrator.",
        });

    const { data: target, error } = await supabaseAdmin
      .from("profiles")
      .select("id,email,roles")
      .eq("id", req.params.id)
      .maybeSingle();
    if (error) throw error;
    if (!target) return res.status(404).json({ message: "User not found" });

    const before: Role[] = target.roles ?? [];
    const after = [...new Set(parsed.data.roles)] as Role[];
    const changed = [
      ...before.filter((r) => !after.includes(r)),
      ...after.filter((r) => !before.includes(r)),
    ];
    if (!changed.length)
      return res.json({ id: target.id, email: target.email, roles: before });

    if (
      changed.some((r) => PRIVILEGED_ROLES.includes(r)) &&
      !can(actor.roles, "roles:assign_privileged")
    )
      return res
        .status(403)
        .json({
          message:
            "Only a Super Admin can grant or remove the Super Admin and Admin roles",
        });

    if (before.includes("super_admin") && !after.includes("super_admin")) {
      const { count } = await supabaseAdmin
        .from("profiles")
        .select("id", { count: "exact", head: true })
        .contains("roles", ["super_admin"]);
      if ((count ?? 0) <= 1)
        return res
          .status(409)
          .json({ message: "There must always be at least one Super Admin" });
    }

    const { data, error: updateError } = await supabaseAdmin
      .from("profiles")
      .update({ roles: after })
      .eq("id", target.id)
      .select("id,email,roles")
      .single();
    if (updateError)
      return res.status(400).json({ message: updateError.message });

    await audit(req, {
      action: "user.roles.update",
      entityType: "user",
      entityId: target.id,
      summary: `Roles of ${target.email}: [${before.join(
        ", "
      )}] → [${after.join(", ")}]`,
      before: { roles: before },
      after: { roles: after },
    });
    res.json(data);
  }
);

/* read the audit log */
router.get("/audit", requirePermission("audit:read"), async (req, res) => {
  const f = z
    .object({
      entity_type: z.string().max(50).optional(),
      entity_id: z.string().max(100).optional(),
      actor_id: z.string().uuid().optional(),
      film_id: z.string().uuid().optional(),
      action: z.string().max(100).optional(),
      from: z.string().datetime().optional(),
      to: z.string().datetime().optional(),
    })
    .safeParse(req.query);
  if (!f.success) return res.status(400).json(f.error.flatten());

  const { page, limit, from } = paging(req.query);
  const v = f.data;
  let q = supabaseAdmin
    .from("audit_log")
    .select("*", { count: "exact" })
    .order("at", { ascending: false })
    .range(from, from + limit - 1);

  if (v.entity_type) q = q.eq("entity_type", v.entity_type);
  if (v.entity_id) q = q.eq("entity_id", v.entity_id);
  if (v.actor_id) q = q.eq("actor_id", v.actor_id);
  if (v.film_id) q = q.eq("film_id", v.film_id);
  if (v.action) q = q.eq("action", v.action);
  if (v.from) q = q.gte("at", v.from);
  if (v.to) q = q.lte("at", v.to);

  const { data, error, count } = await q;
  if (error) throw error;
  res.json({ page, limit, total: count, items: data });
});

export default router;
