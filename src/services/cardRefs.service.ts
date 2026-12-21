import { supabaseAdmin } from "../config/supabase";
import { presentItem } from "./content.service";
import { inChunks, liveItems } from "./film.service";

/* live cards of one film, returned in the order of the ids given */
export async function liveCards(
  ids: string[],
  videoId: string,
  locale: string
) {
  const items = await inChunks(ids, (c) =>
    supabaseAdmin
      .from("content_items")
      .select(
        "*, card:cards(*), translations:content_translations(locale,live_version_id)"
      )
      .in("id", c)
      .eq("type", "card")
      .eq("video_id", videoId)
  );
  const byId = new Map(
    (await liveItems(items, locale)).map((x) => [x.item.id as string, x])
  );
  return ids.flatMap((id) => {
    const x = byId.get(id);
    if (!x) return [];
    const view = presentItem(x.item);
    return [
      {
        id,
        kind: view.card?.kind ?? null,
        title: x.data.title ?? null,
        subtitle: x.data.subtitle ?? null,
        overview: x.data.overview ?? [],
        on_screen: x.data.on_screen ?? null,
        facts: x.data.facts ?? [],
        questions: x.data.questions ?? [],
        sources: x.data.sources ?? [],
        images: view.images,
        picture: view.card?.picture ?? null,
        locale: x.locale,
        fallback: x.fallback,
      },
    ];
  });
}

/* every card shown at any point during the scene */
export async function sceneCardIds(
  videoId: string,
  scene: { start_ms: number; end_ms: number }
) {
  const { data, error } = await supabaseAdmin
    .from("placements")
    .select("card_id")
    .eq("video_id", videoId)
    .not("broken", "is", true)
    .lt("start_ms", scene.end_ms)
    .gt("end_ms", scene.start_ms)
    .order("start_ms");
  if (error) throw error;
  return [...new Set((data ?? []).map((p: any) => p.card_id as string))];
}

/* cards the selected card points to, and cards that point to it */
export async function cardReferences(cardId: string) {
  const [out, inc] = await Promise.all([
    supabaseAdmin
      .from("content_links")
      .select("to_id,kind")
      .eq("from_id", cardId),
    supabaseAdmin
      .from("content_links")
      .select("from_id,kind")
      .eq("to_id", cardId),
  ]);
  if (out.error) throw out.error;
  if (inc.error) throw inc.error;

  const refs = new Map<string, { kinds: Set<string>; dirs: Set<string> }>();
  const add = (id: string, kind: string, dir: string) => {
    const r = refs.get(id) ?? {
      kinds: new Set<string>(),
      dirs: new Set<string>(),
    };
    r.kinds.add(kind);
    r.dirs.add(dir);
    refs.set(id, r);
  };
  (out.data ?? []).forEach((l: any) => add(l.to_id, l.kind, "outgoing"));
  (inc.data ?? []).forEach((l: any) => add(l.from_id, l.kind, "incoming"));
  return refs;
}
