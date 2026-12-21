import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    create table public.subtitle_tracks (
      id uuid primary key default gen_random_uuid(),
      video_id uuid not null references public.videos(id) on delete cascade,
      locale text not null check (locale ~ '^[a-z]{2,3}(-[A-Za-z0-9]+){0,1}$'),
      locked boolean not null default false,
      source_version integer not null default 0,
      dirty boolean not null default true,
      published_vtt text,
      published_at timestamptz,
      published_by uuid references public.profiles(id) on delete set null,
      created_by uuid references public.profiles(id) on delete set null,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      unique (video_id, locale)
    );

    create table public.subtitle_lines (
      id uuid primary key default gen_random_uuid(),
      track_id uuid not null references public.subtitle_tracks(id) on delete cascade,
      line_no integer not null check (line_no >= 1),
      start_ms integer check (start_ms >= 0),
      end_ms integer,
      text text not null check (length(text) between 1 and 1000),
      origin text not null default 'human' check (origin in ('human', 'machine')),
      reviewed boolean not null default true,
      reviewed_by uuid references public.profiles(id) on delete set null,
      source_text text,
      updated_by uuid references public.profiles(id) on delete set null,
      updated_at timestamptz not null default now(),
      unique (track_id, line_no),
      constraint subtitle_timing_pair check ((start_ms is null) = (end_ms is null)),
      constraint subtitle_timing_order check (end_ms is null or end_ms > start_ms)
    );

    create trigger subtitle_tracks_updated before update on public.subtitle_tracks
      for each row execute function public.set_updated_at();
    create trigger subtitle_lines_updated before update on public.subtitle_lines
      for each row execute function public.set_updated_at();

    -- a locked track cannot be changed line by line, by anyone
    create function public.subtitle_lines_guard() returns trigger
    language plpgsql set search_path = '' as $$
    declare
      v_track uuid;
      v_locked boolean;
    begin
      if tg_op = 'DELETE' then v_track := old.track_id; else v_track := new.track_id; end if;
      select locked into v_locked from public.subtitle_tracks where id = v_track;
      if coalesce(v_locked, false) then
        raise exception 'This subtitle track is locked' using errcode = 'P0423';
      end if;
      if tg_op = 'DELETE' then return old; end if;
      return new;
    end; $$;

    create trigger subtitle_lines_locked before insert or update or delete on public.subtitle_lines
      for each row execute function public.subtitle_lines_guard();

    alter table public.subtitle_tracks enable row level security;
    alter table public.subtitle_lines enable row level security;
    grant select, insert, update, delete on public.subtitle_tracks, public.subtitle_lines to service_role;

    -- the only way to change a locked track: replace it whole, in one transaction, with an audit entry
    create or replace function public.subtitle_import_source(
      p_video_id uuid, p_locale text, p_lines jsonb, p_reason text,
      p_actor_id uuid, p_actor_email text, p_actor_roles public.app_role[]
    ) returns public.subtitle_tracks
    language plpgsql set search_path = '' as $$
    declare
      t public.subtitle_tracks;
      v_before integer;
      v_version_before integer;
    begin
      if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
        raise exception 'There are no subtitle lines to import' using errcode = 'P0409';
      end if;

      insert into public.subtitle_tracks (video_id, locale, created_by)
      values (p_video_id, p_locale, p_actor_id)
      on conflict (video_id, locale) do nothing;

      select * into t from public.subtitle_tracks
       where video_id = p_video_id and locale = p_locale for update;
      v_version_before := t.source_version;
      select count(*) into v_before from public.subtitle_lines where track_id = t.id;

      if v_before > 0 and (p_reason is null or length(trim(p_reason)) = 0) then
        raise exception 'A reason is required to replace locked subtitles' using errcode = 'P0409';
      end if;

      update public.subtitle_tracks set locked = false where id = t.id;
      delete from public.subtitle_lines where track_id = t.id;
      insert into public.subtitle_lines (track_id, line_no, start_ms, end_ms, text, updated_by)
      select t.id, e.ord::integer, (e.v->>'start_ms')::integer, (e.v->>'end_ms')::integer, e.v->>'text', p_actor_id
        from jsonb_array_elements(p_lines) with ordinality as e(v, ord);

      update public.subtitle_tracks
         set locked = true, source_version = source_version + 1, dirty = true
       where id = t.id returning * into t;

      insert into public.audit_log
        (actor_id, actor_email, actor_roles, action, entity_type, entity_id, film_id, summary, before, after)
      values
        (p_actor_id, p_actor_email, p_actor_roles, 'subtitles.source.import', 'subtitle_track',
         t.id::text, p_video_id,
         case when v_before > 0 then format('Replaced locked %s subtitles (%s lines)', p_locale, jsonb_array_length(p_lines))
              else format('Imported %s subtitles (%s lines)', p_locale, jsonb_array_length(p_lines)) end,
         jsonb_build_object('lines', v_before, 'source_version', v_version_before),
         jsonb_build_object('lines', jsonb_array_length(p_lines), 'source_version', t.source_version, 'reason', p_reason));

      return t;
    end; $$;

    revoke all on function public.subtitle_import_source(uuid, text, jsonb, text, uuid, text, public.app_role[])
      from public, anon, authenticated;
    grant execute on function public.subtitle_import_source(uuid, text, jsonb, text, uuid, text, public.app_role[])
      to service_role;
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    drop function if exists public.subtitle_import_source(uuid, text, jsonb, text, uuid, text, public.app_role[]);
    drop table if exists public.subtitle_lines;
    drop function if exists public.subtitle_lines_guard();
    drop table if exists public.subtitle_tracks;
  `);
}
