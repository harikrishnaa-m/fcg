import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    /* ---------- 24 FPS grid helpers ---------- */

    create function public.snap_ms(ms integer) returns integer
    language sql immutable parallel safe as $$
      select round(round(ms::bigint * 24 / 1000.0) * 1000 / 24.0)::integer
    $$;

    create function public.on_grid(ms integer) returns boolean
    language sql immutable parallel safe as $$
      select public.snap_ms(ms) = ms
    $$;

    create function public.next_frame_ms(ms integer) returns integer
    language sql immutable parallel safe as $$
      select round((round(ms::bigint * 24 / 1000.0) + 1) * 1000 / 24.0)::integer
    $$;

    alter table public.scenes
      add constraint scenes_on_grid check (public.on_grid(start_ms) and public.on_grid(end_ms));

    /* ---------- card position is now milliseconds ---------- */

    alter table public.content_items rename column anchor_seconds to anchor_ms;
    update public.content_items set anchor_ms = anchor_ms * 1000 where anchor_ms is not null;
    alter table public.content_items drop constraint card_needs_film_position;
    alter table public.content_items
      add constraint card_needs_film check (type <> 'card' or video_id is not null),
      add constraint content_items_anchor_on_grid check (anchor_ms is null or public.on_grid(anchor_ms));

    /* ---------- subtitle lines onto the frame grid ---------- */

    alter table public.subtitle_lines disable trigger subtitle_lines_locked;
    update public.subtitle_lines
       set start_ms = public.snap_ms(start_ms),
           end_ms = greatest(public.snap_ms(end_ms), public.next_frame_ms(public.snap_ms(start_ms)))
     where start_ms is not null and end_ms is not null;
    alter table public.subtitle_lines enable trigger subtitle_lines_locked;
    alter table public.subtitle_lines
      add constraint subtitle_lines_on_grid check (
        (start_ms is null or public.on_grid(start_ms)) and (end_ms is null or public.on_grid(end_ms))
      );
    update public.subtitle_tracks set dirty = true where published_vtt is not null;

    /* ---------- shots and placements ---------- */

    create type public.placement_layer as enum ('on_screen', 'in_scene');
    create type public.placement_anchor as enum ('time', 'subtitle_line', 'shot', 'scene');

    create table public.shots (
      id uuid primary key default gen_random_uuid(),
      video_id uuid not null references public.videos(id) on delete cascade,
      start_ms integer not null check (start_ms >= 0),
      end_ms integer not null,
      still_path text,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      constraint shot_range check (end_ms > start_ms),
      constraint shots_on_grid check (public.on_grid(start_ms) and public.on_grid(end_ms))
    );
    create index on public.shots (video_id, start_ms);

    create table public.placements (
      id uuid primary key default gen_random_uuid(),
      video_id uuid not null references public.videos(id) on delete cascade,
      card_id uuid not null references public.cards(id) on delete cascade,
      layer public.placement_layer not null,
      anchor_type public.placement_anchor not null,
      anchor_scene_id uuid references public.scenes(id) on delete restrict,
      anchor_shot_id uuid references public.shots(id) on delete restrict,
      anchor_line_no integer check (anchor_line_no >= 1),
      start_ms integer not null check (start_ms >= 0),
      end_ms integer not null,
      hotspot_x numeric(6,5),
      hotspot_y numeric(6,5),
      broken boolean not null default false,
      broken_reason text,
      source text not null default 'human' check (source in ('human', 'ai', 'migrated')),
      created_by uuid references public.profiles(id) on delete set null,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      constraint placement_range check (end_ms > start_ms),
      constraint placement_on_grid check (public.on_grid(start_ms) and public.on_grid(end_ms)),
      constraint placement_anchor_shape check (
        (anchor_type = 'time' and anchor_scene_id is null and anchor_shot_id is null and anchor_line_no is null) or
        (anchor_type = 'subtitle_line' and anchor_line_no is not null and anchor_scene_id is null and anchor_shot_id is null) or
        (anchor_type = 'shot' and anchor_shot_id is not null and anchor_scene_id is null and anchor_line_no is null) or
        (anchor_type = 'scene' and anchor_scene_id is not null and anchor_shot_id is null and anchor_line_no is null)
      ),
      constraint placement_layer_rule check ((layer = 'in_scene') = (anchor_type = 'scene')),
      constraint placement_hotspot_rule check (
        (hotspot_x is null) = (hotspot_y is null)
        and (hotspot_x is null or (hotspot_x between 0 and 1 and hotspot_y between 0 and 1 and layer = 'on_screen'))
      )
    );
    create index on public.placements (video_id, start_ms);
    create index on public.placements (card_id);

    /* existing cards become one time-anchored placement each (hotspots: percent to fraction) */
    insert into public.placements
      (video_id, card_id, layer, anchor_type, start_ms, end_ms, hotspot_x, hotspot_y, source)
    select ci.video_id, ci.id, 'on_screen'::public.placement_layer, 'time'::public.placement_anchor,
           ci.anchor_ms, ci.anchor_ms + coalesce(c.visible_seconds, 5) * 1000,
           case when c.hotspot_x is null then null else c.hotspot_x / 100 end,
           case when c.hotspot_y is null then null else c.hotspot_y / 100 end,
           'migrated'
      from public.content_items ci
      join public.cards c on c.id = ci.id
     where ci.type = 'card' and ci.anchor_ms is not null;

    /* ---------- guards and the derived card position ---------- */

    create function public.placement_guard() returns trigger
    language plpgsql set search_path = '' as $$
    declare
      v_film uuid;
      v_type public.content_type;
    begin
      select video_id, type into v_film, v_type from public.content_items where id = new.card_id;
      if v_type is distinct from 'card'::public.content_type or v_film is distinct from new.video_id then
        raise exception 'That card does not belong to this film' using errcode = 'P0409';
      end if;
      if new.anchor_scene_id is not null and not exists
         (select 1 from public.scenes where id = new.anchor_scene_id and video_id = new.video_id) then
        raise exception 'That scene does not belong to this film' using errcode = 'P0409';
      end if;
      if new.anchor_shot_id is not null and not exists
         (select 1 from public.shots where id = new.anchor_shot_id and video_id = new.video_id) then
        raise exception 'That shot does not belong to this film' using errcode = 'P0409';
      end if;
      if tg_op = 'UPDATE' and (new.card_id <> old.card_id or new.video_id <> old.video_id) then
        raise exception 'A placement cannot move to another card or film' using errcode = 'P0409';
      end if;
      return new;
    end; $$;

    create trigger placements_guard before insert or update on public.placements
      for each row execute function public.placement_guard();

    /* a card's own position is the start of its earliest placement */
    create function public.placement_sync_anchor() returns trigger
    language plpgsql set search_path = '' as $$
    declare v_card uuid;
    begin
      v_card := case when tg_op = 'DELETE' then old.card_id else new.card_id end;
      update public.content_items
         set anchor_ms = (select min(start_ms) from public.placements where card_id = v_card)
       where id = v_card;
      return null;
    end; $$;

    create trigger placements_sync after insert or update or delete on public.placements
      for each row execute function public.placement_sync_anchor();

    create trigger shots_updated before update on public.shots
      for each row execute function public.set_updated_at();
    create trigger placements_updated before update on public.placements
      for each row execute function public.set_updated_at();

    /* ---------- suggestions become proposed placements ---------- */

    drop function if exists public.card_suggestion_decide(uuid, text, integer, numeric, numeric, text, uuid, text, public.app_role[]);

    alter table public.card_suggestions
      add column layer public.placement_layer not null default 'on_screen',
      add column anchor_type public.placement_anchor not null default 'time',
      add column anchor_scene_id uuid references public.scenes(id) on delete cascade,
      add column anchor_shot_id uuid references public.shots(id) on delete cascade,
      add column anchor_line_no integer check (anchor_line_no >= 1),
      add column start_ms integer,
      add column end_ms integer,
      add column placement_id uuid references public.placements(id) on delete set null;

    update public.card_suggestions
       set start_ms = suggested_seconds * 1000, end_ms = suggested_seconds * 1000 + 5000;
    alter table public.card_suggestions alter column start_ms set not null;
    alter table public.card_suggestions alter column end_ms set not null;

    alter table public.card_suggestions drop constraint if exists card_suggestions_hotspot_x_check;
    alter table public.card_suggestions drop constraint if exists card_suggestions_hotspot_y_check;
    alter table public.card_suggestions alter column hotspot_x type numeric(6,5) using (hotspot_x / 100);
    alter table public.card_suggestions alter column hotspot_y type numeric(6,5) using (hotspot_y / 100);
    alter table public.card_suggestions alter column hotspot_x drop not null;
    alter table public.card_suggestions alter column hotspot_y drop not null;

    alter table public.card_suggestions
      drop column suggested_seconds,
      drop column final_seconds,
      drop column final_x,
      drop column final_y;

    alter table public.card_suggestions
      add constraint suggestion_range check (end_ms > start_ms),
      add constraint suggestion_on_grid check (public.on_grid(start_ms) and public.on_grid(end_ms)),
      add constraint suggestion_hotspot check (
        (hotspot_x is null) = (hotspot_y is null)
        and (hotspot_x is null or (hotspot_x between 0 and 1 and hotspot_y between 0 and 1))
      ),
      add constraint suggestion_anchor_shape check (
        (anchor_type = 'time' and anchor_scene_id is null and anchor_shot_id is null and anchor_line_no is null) or
        (anchor_type = 'subtitle_line' and anchor_line_no is not null and anchor_scene_id is null and anchor_shot_id is null) or
        (anchor_type = 'shot' and anchor_shot_id is not null and anchor_scene_id is null and anchor_line_no is null) or
        (anchor_type = 'scene' and anchor_scene_id is not null and anchor_shot_id is null and anchor_line_no is null)
      ),
      add constraint suggestion_layer_rule check ((layer = 'in_scene') = (anchor_type = 'scene'));

    /* hotspot, visible time and position now live in placements */
    alter table public.cards drop constraint if exists cards_hotspot_pair;
    alter table public.cards
      drop column hotspot_x,
      drop column hotspot_y,
      drop column visible_seconds;

    /* ---------- access ---------- */

    alter table public.shots enable row level security;
    alter table public.placements enable row level security;
    grant select, insert, update, delete on public.shots, public.placements to service_role;

    /* ---------- atomic decision on a suggestion ---------- */

    create or replace function public.card_suggestion_decide(
      p_suggestion_id uuid, p_action text, p_final jsonb, p_moved boolean, p_note text,
      p_actor_id uuid, p_actor_email text, p_actor_roles public.app_role[]
    ) returns public.card_suggestions
    language plpgsql set search_path = '' as $$
    declare
      s public.card_suggestions;
      pl public.placements;
    begin
      select * into s from public.card_suggestions where id = p_suggestion_id for update;
      if not found then raise exception 'Suggestion not found' using errcode = 'P0404'; end if;
      if s.status <> 'pending' then
        raise exception 'This suggestion was already decided' using errcode = 'P0409';
      end if;

      if p_action = 'reject' then
        update public.card_suggestions
           set status = 'rejected', decided_by = p_actor_id, decided_at = now(), decision_note = p_note
         where id = s.id returning * into s;

        insert into public.audit_log
          (actor_id, actor_email, actor_roles, action, entity_type, entity_id, film_id, summary, before, after)
        values
          (p_actor_id, p_actor_email, p_actor_roles, 'placement.suggestion.reject', 'card_suggestion',
           s.id::text, s.video_id, format('Rejected a suggestion for card %s', s.card_id),
           jsonb_build_object('status', 'pending'),
           jsonb_build_object('status', 'rejected', 'note', p_note));
        return s;

      elsif p_action = 'accept' then
        insert into public.placements
          (video_id, card_id, layer, anchor_type, anchor_scene_id, anchor_shot_id, anchor_line_no,
           start_ms, end_ms, hotspot_x, hotspot_y, source, created_by)
        values
          (s.video_id, s.card_id,
           (p_final->>'layer')::public.placement_layer,
           (p_final->>'anchor_type')::public.placement_anchor,
           nullif(p_final->>'anchor_scene_id', '')::uuid,
           nullif(p_final->>'anchor_shot_id', '')::uuid,
           nullif(p_final->>'anchor_line_no', '')::integer,
           (p_final->>'start_ms')::integer,
           (p_final->>'end_ms')::integer,
           nullif(p_final->>'hotspot_x', '')::numeric,
           nullif(p_final->>'hotspot_y', '')::numeric,
           'ai', p_actor_id)
        returning * into pl;

        update public.card_suggestions
           set status = case when p_moved then 'moved'::public.suggestion_status
                             else 'accepted'::public.suggestion_status end,
               placement_id = pl.id, decided_by = p_actor_id, decided_at = now(), decision_note = p_note
         where id = s.id returning * into s;

        insert into public.audit_log
          (actor_id, actor_email, actor_roles, action, entity_type, entity_id, film_id, summary, before, after)
        values
          (p_actor_id, p_actor_email, p_actor_roles,
           case when p_moved then 'placement.suggestion.move' else 'placement.suggestion.accept' end,
           'card_suggestion', s.id::text, s.video_id,
           case when p_moved then format('Moved and accepted a suggestion for card %s', s.card_id)
                else format('Accepted a suggestion for card %s', s.card_id) end,
           jsonb_build_object('start_ms', s.start_ms, 'end_ms', s.end_ms, 'hotspot_x', s.hotspot_x, 'hotspot_y', s.hotspot_y),
           jsonb_build_object('placement_id', pl.id, 'start_ms', pl.start_ms, 'end_ms', pl.end_ms,
                              'hotspot_x', pl.hotspot_x, 'hotspot_y', pl.hotspot_y, 'note', p_note)),
          (p_actor_id, p_actor_email, p_actor_roles, 'placement.create', 'placement', pl.id::text, s.video_id,
           'Placement created from an AI suggestion', null,
           jsonb_build_object('card_id', pl.card_id, 'layer', pl.layer, 'start_ms', pl.start_ms, 'end_ms', pl.end_ms));
        return s;

      else
        raise exception 'Unknown action' using errcode = 'P0409';
      end if;
    end; $$;

    revoke all on function public.card_suggestion_decide(uuid, text, jsonb, boolean, text, uuid, text, public.app_role[])
      from public, anon, authenticated;
    grant execute on function public.card_suggestion_decide(uuid, text, jsonb, boolean, text, uuid, text, public.app_role[])
      to service_role;
  `);
}

export async function down(): Promise<void> {
  throw new Error(
    "This migration cannot be reversed. Restore from the backup taken before it."
  );
}
