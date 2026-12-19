import { RequestHandler } from "express";
import { supabaseAdmin } from "../config/supabase";
import type { AuthRequest } from "../middleware/auth";

const SECRET_KEYS = new Set([
  "password",
  "token",
  "access_token",
  "refresh_token",
]);

function clean(body: unknown) {
  try {
    const s = JSON.stringify(body ?? null, (k, v) =>
      SECRET_KEYS.has(k) ? "[redacted]" : v
    );
    return s.length > 20000 ? { truncated: true } : JSON.parse(s);
  } catch {
    return null;
  }
}

export type AuditEntry = {
  action: string;
  entityType: string;
  entityId?: string;
  filmId?: string | null;
  summary?: string;
  before?: unknown;
  after?: unknown;
};

/* explicit entry, with before/after. Use it for approvals, role changes and similar. */
export async function audit(req: AuthRequest<any>, e: AuditEntry) {
  req.res!.locals.audited = true; // the automatic net below then skips this request
  const { error } = await supabaseAdmin.from("audit_log").insert({
    actor_id: req.user?.id,
    actor_email: req.user?.email,
    actor_roles: req.user?.roles,
    action: e.action,
    entity_type: e.entityType,
    entity_id: e.entityId,
    film_id: e.filmId ?? null,
    summary: e.summary,
    before: e.before ?? null,
    after: e.after ?? null,
    ip: req.ip,
  });
  if (error) {
    console.error("AUDIT WRITE FAILED", error, e);
    throw error;
  }
}

/* automatic net: every successful POST/PUT/PATCH/DELETE in the admin area is logged */
export const auditWrites: RequestHandler = (
  req: AuthRequest<any>,
  res,
  next
) => {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();

  res.on("finish", () => {
    if (res.statusCode >= 400 || res.locals.audited) return;
    const route = req.route
      ? `${req.baseUrl}${req.route.path}`
      : req.originalUrl.split("?")[0];
    supabaseAdmin
      .from("audit_log")
      .insert({
        actor_id: req.user?.id,
        actor_email: req.user?.email,
        actor_roles: req.user?.roles,
        action: `${req.method} ${route}`,
        entity_type: "http",
        entity_id: req.params?.id ?? null,
        film_id: req.params?.videoId ?? null,
        after: clean(req.body),
        ip: req.ip,
      })
      .then(({ error }) => {
        if (error) console.error("AUDIT WRITE FAILED", error);
      });
  });
  next();
};
