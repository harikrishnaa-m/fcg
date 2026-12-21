/* "00:05" or "1:02:03" -> seconds */
export function parseTimestamp(v: string | number): number {
  if (typeof v === "number") return Math.round(v);
  return v
    .split(":")
    .map(Number)
    .reduce((acc, p) => acc * 60 + p, 0);
}

export function formatTimestamp(total: number): string {
  const h = Math.floor(total / 3600);
  const m = String(Math.floor((total % 3600) / 60)).padStart(2, "0");
  const s = String(total % 60).padStart(2, "0");
  return h ? `${h}:${m}:${s}` : `${m}:${s}`;
}
