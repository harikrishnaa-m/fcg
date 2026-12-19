// export const LOCALES = ["en", "es", "hi"] as const;
// export const KINDS = ["place", "person", "event", "object", "term"] as const; // edit to match your kinds
// export const STAGES = [
//   "draft",
//   "fact_check",
//   "theology",
//   "final_signoff",
//   "ready",
// ] as const;
// export type Stage = (typeof STAGES)[number];

// export const NEXT_STAGE: Partial<Record<Stage, Stage>> = {
//   draft: "fact_check",
//   fact_check: "theology",
//   theology: "final_signoff",
//   final_signoff: "ready",
// };

// export const pickLocale = (q: unknown) =>
//   typeof q === "string" && (LOCALES as readonly string[]).includes(q)
//     ? q
//     : "en";

// /* "00:05" or "1:02:03" -> seconds */
// export function parseTimestamp(v: string | number): number {
//   if (typeof v === "number") return v;
//   return v
//     .split(":")
//     .map(Number)
//     .reduce((acc, p) => acc * 60 + p, 0);
// }

// export function formatTimestamp(total: number): string {
//   const h = Math.floor(total / 3600);
//   const m = String(Math.floor((total % 3600) / 60)).padStart(2, "0");
//   const s = String(total % 60).padStart(2, "0");
//   return h ? `${h}:${m}:${s}` : `${m}:${s}`;
// }

// /* the fields that go through review */
// export const WORDING_FIELDS = [
//   "title",
//   "subtitle",
//   "overview",
//   "on_screen",
//   "facts",
//   "questions",
//   "sources",
// ] as const;

// const stable = (v: any): string =>
//   JSON.stringify(v, (_k, val) =>
//     val && typeof val === "object" && !Array.isArray(val)
//       ? Object.fromEntries(
//           Object.entries(val).sort(([a], [b]) => a.localeCompare(b))
//         )
//       : val
//   );

// export const wordingOf = (row: any) =>
//   Object.fromEntries(WORDING_FIELDS.map((f) => [f, row?.[f] ?? null]));

// export const sameWording = (a: any, b: any) =>
//   stable(wordingOf(a)) === stable(wordingOf(b));

// /* what the status bar shows */
// export function stateOf(t: any) {
//   const live = !!t.published;
//   if (t.status === "ready")
//     return live && sameWording(t, t.published) ? "live" : "ready_to_publish";
//   return live ? "live_waiting_signoff" : t.status;
// }

// /* problems that block a card from entering review */
// export function reviewProblems(t: any): string[] {
//   const problems: string[] = [];
//   if (!t.title?.trim()) problems.push("Title is required");
//   if (!t.overview?.length) problems.push("Add at least one overview paragraph");
//   if (!t.sources?.length) problems.push("Every card needs at least one source");
//   return problems;
// }

// export function presentCard(c: any) {
//   return {
//     id: c.id,
//     video_id: c.video_id,
//     kind: c.kind,
//     appears_at: formatTimestamp(c.appears_at_seconds),
//     appears_at_seconds: c.appears_at_seconds,
//     picture: {
//       url: c.picture_url,
//       label: c.picture_label,
//       zoom: c.picture_zoom,
//       focus: { x: c.focus_x, y: c.focus_y },
//     },
//     linked_article_id: c.linked_article_id,
//     linked_extra_id: c.linked_extra_id,
//     created_at: c.created_at,
//     updated_at: c.updated_at,
//   };
// }
