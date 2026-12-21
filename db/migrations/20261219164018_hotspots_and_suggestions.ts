import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    alter table public.cards
      add column hotspot_x numeric(5,2) check (hotspot_x between 0 and 100),
      add column hotspot_y numeric(5,2) check (hotspot_y between 0 and 100),
      add column visible_seconds integer check (visible_seconds between 1 and 600),
      add constraint cards_hotspot_pair check ((hotspot_x is null) = (hotspot_y is null));

    create type public.suggestion_status as enum ('pending', 'accepted', 'moved', 'rejected', 'superseded');

    create table public.card_suggestions (
      id uuid primary key default gen_random_uuid(),
      video_id uuid not null references public.videos(id) on delete cascade,
      card_id uuid not null references public.cards(id) on delete cascade,
      suggested_seconds integer not null check (suggested_seconds >= 0),
      hotspot_x numeric(5,2) not null check (hotspot_x between 0 and 100),
      hotspot_y numeric(5,2) not null check (hotspot_y between 0 and 100),
      confidence numeric(4,3) check (confidence between 0 and 1),
      reason text,
      source text not null default 'ai',
      status public.suggestion_status not null default 'pending',
      final_seconds integer,
      final_x numeric(5,2),
      final_y numeric(5,2),
      decision_note text,
      decided_by uuid references public.profiles(id) on delete set null,
      decided_at timestamptz,
      created_by uuid references public.profiles(id) on delete set null,
      created_at timestamptz not null default now()
    );
    create index on public.card_suggestions (video_id, status);
    create index on public.card_suggestions (card_id, status);

    alter table public.card_suggestions enable row level security;
    grant select, insert, update, delete on public.card_suggestions to service_role;

    create or replace function public.card_suggestion_decide(
      p_suggestion_id uuid, p_action text, p_seconds integer, p_x numeric, p_y numeric, p_note text,
      p_actor_id uuid, p_actor_email text, p_actor_roles public.app_role[]
    ) returns public.card_suggestions
    language plpgsql set search_path = '' as $$
    declare
      s public.card_suggestions;
      i_before public.content_items;
      c_before public.cards;
      v_seconds integer;
      v_x numeric;
      v_y numeric;
      v_moved boolean;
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
        v_seconds := coalesce(p_seconds, s.suggested_seconds);
        v_x := coalesce(p_x, s.hotspot_x);
        v_y := coalesce(p_y, s.hotspot_y);
        v_moved := v_seconds <> s.suggested_seconds or v_x <> s.hotspot_x or v_y <> s.hotspot_y;

        select * into i_before from public.content_items where id = s.card_id for update;
        select * into c_before from public.cards where id = s.card_id for update;
        if i_before.id is null or c_before.id is null then
          raise exception 'The card no longer exists' using errcode = 'P0404';
        end if;

        update public.content_items set anchor_seconds = v_seconds where id = s.card_id;
        update public.cards set hotspot_x = v_x, hotspot_y = v_y where id = s.card_id;

        update public.card_suggestions
           set status = case when v_moved then 'moved'::public.suggestion_status
                             else 'accepted'::public.suggestion_status end,
               final_seconds = v_seconds, final_x = v_x, final_y = v_y,
               decided_by = p_actor_id, decided_at = now(), decision_note = p_note
         where id = s.id returning * into s;

        -- any other pending suggestion for this card is now out of date
        update public.card_suggestions
           set status = 'superseded', decided_at = now()
         where card_id = s.card_id and status = 'pending' and id <> s.id;

        insert into public.audit_log
          (actor_id, actor_email, actor_roles, action, entity_type, entity_id, film_id, summary, before, after)
        values
          (p_actor_id, p_actor_email, p_actor_roles,
           case when v_moved then 'placement.suggestion.move' else 'placement.suggestion.accept' end,
           'card_suggestion', s.id::text, s.video_id,
           case when v_moved then format('Moved and accepted a suggestion for card %s', s.card_id)
                else format('Accepted a suggestion for card %s', s.card_id) end,
           jsonb_build_object('seconds', s.suggested_seconds, 'x', s.hotspot_x, 'y', s.hotspot_y),
           jsonb_build_object('seconds', v_seconds, 'x', v_x, 'y', v_y, 'note', p_note)),
          (p_actor_id, p_actor_email, p_actor_roles, 'placement.update', 'content_item',
           s.card_id::text, s.video_id, 'Placement set from an AI suggestion',
           jsonb_build_object('seconds', i_before.anchor_seconds, 'x', c_before.hotspot_x, 'y', c_before.hotspot_y),
           jsonb_build_object('seconds', v_seconds, 'x', v_x, 'y', v_y));
        return s;

      else
        raise exception 'Unknown action' using errcode = 'P0409';
      end if;
    end; $$;

    revoke all on function public.card_suggestion_decide(uuid, text, integer, numeric, numeric, text, uuid, text, public.app_role[])
      from public, anon, authenticated;
    grant execute on function public.card_suggestion_decide(uuid, text, integer, numeric, numeric, text, uuid, text, public.app_role[])
      to service_role;
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    drop function if exists public.card_suggestion_decide(uuid, text, integer, numeric, numeric, text, uuid, text, public.app_role[]);
    drop table if exists public.card_suggestions;
    drop type if exists public.suggestion_status;
    alter table public.cards
      drop constraint if exists cards_hotspot_pair,
      drop column if exists hotspot_x,
      drop column if exists hotspot_y,
      drop column if exists visible_seconds;
  `);
}
