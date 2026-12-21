import { supabaseAdmin } from "../config/supabase";
import { can, Permission, Role } from "./permissions";
import {
  ContentType,
  readinessProblems,
  permissionToAdvance,
  translationState,
} from "./content.service";

export type TransitionAction = "advance" | "request_change" | "unpublish";

export type TransitionOutcome =
  | { ok: true; result: { status: string; state: string; has_live: boolean } }
  | { ok: false; status: number; body: Record<string, unknown> };

const fail = (
  status: number,
  message: string,
  extra: Record<string, unknown> = {}
): TransitionOutcome => ({
  ok: false,
  status,
  body: { message, ...extra },
});

const RPC_STATUS: Record<string, number> = {
  P0404: 404,
  P0409: 409,
  P0403: 403,
  P0422: 422,
};

export async function performTransition(
  action: TransitionAction,
  args: {
    itemId: string;
    locale: string;
    user: { id: string; email?: string; roles: Role[] };
    note?: string;
  }
): Promise<TransitionOutcome> {
  const note = args.note?.trim().slice(0, 1000) || undefined;
  if (action === "request_change" && !note)
    return fail(400, "A note explaining what must change is required");

  const { data: t, error: tError } = await supabaseAdmin
    .from("content_translations")
    .select("*")
    .eq("item_id", args.itemId)
    .eq("locale", args.locale)
    .maybeSingle();
  if (tError) throw tError;
  if (!t) return fail(404, "Translation not found");

  let need: Permission | null;
  if (action === "unpublish") need = "content:approve";
  else if (action === "advance") need = permissionToAdvance(t.status, t.locale);
  else
    need =
      t.status === "draft" ? null : permissionToAdvance(t.status, t.locale);

  if (!need)
    return fail(
      409,
      action === "advance"
        ? "Already live"
        : "There is nothing to send back from this stage"
    );
  if (!can(args.user.roles, need))
    return fail(403, `Your role cannot do this at the "${t.status}" stage`, {
      required: need,
    });

  if (action === "advance") {
    if (!t.current_version_id)
      return fail(409, "There is nothing to review yet");
    if (t.status === "draft") {
      const [{ data: item }, { data: ver }] = await Promise.all([
        supabaseAdmin
          .from("content_items")
          .select("type")
          .eq("id", t.item_id)
          .single(),
        supabaseAdmin
          .from("content_versions")
          .select("data")
          .eq("id", t.current_version_id)
          .maybeSingle(),
      ]);
      const problems = readinessProblems(item!.type as ContentType, ver?.data);
      if (problems.length)
        return fail(400, "Not ready for review", { problems });
    }
  }

  const { data, error } = await supabaseAdmin.rpc("content_transition", {
    p_translation_id: t.id,
    p_action: action,
    p_expected: t.status,
    p_note: note ?? null,
    p_actor_id: args.user.id,
    p_actor_email: args.user.email ?? null,
    p_actor_roles: args.user.roles,
  });
  if (error) {
    const status = RPC_STATUS[error.code ?? ""];
    if (!status) {
      console.error("RPC failed:", error);
      return fail(500, "Internal server error");
    }
    return fail(status, error.message);
  }

  const row = Array.isArray(data) ? data[0] : data;
  return {
    ok: true,
    result: {
      status: row.status,
      state: translationState(row),
      has_live: !!row.live_version_id,
    },
  };
}
