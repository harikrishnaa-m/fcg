create type public.content_type as enum ('card', 'article', 'backstory', 'profile', 'group', 'ui_text');
create type public.workflow_status as enum ('draft', 'fact_check', 'theology_review', 'waiting_approval', 'live');

/* ---------- tables ---------- */

create table public.content_items (
  id uuid primary key default gen_random_uuid(),
  type public.content_type not null,
  video_id uuid references public.videos(id) on delete cascade,   -- null for global items such as UI text
  key text,                                                       -- UI text key, e.g. 'nav.home'
  anchor_seconds integer check (anchor_seconds >= 0),             -- position in the film, used for "film order"
  sort_order integer not null default 0,
  meta jsonb not null default '{}',
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint card_needs_film_position check (type <> 'card' or (video_id is not null and anchor_seconds is not null)),
  constraint ui_text_needs_key check (type <> 'ui_text' or key is not null)
);
create unique index content_items_key_uniq on public.content_items
  (type, coalesce(video_id, '00000000-0000-0000-0000-000000000000'::uuid), key) where key is not null;
create index content_items_film_idx on public.content_items (video_id, type, anchor_seconds, sort_order);

create table public.content_translations (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.content_items(id) on delete cascade,
  locale text not null check (locale ~ '^[a-z]{2,3}(-[A-Za-z0-9]+)?$'),
  status public.workflow_status not null default 'draft',
  current_version_id uuid,
  live_version_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (item_id, locale)
);
create index on public.content_translations (status, item_id);

create table public.content_versions (
  id uuid primary key default gen_random_uuid(),
  translation_id uuid not null references public.content_translations(id) on delete cascade,
  version_no integer not null,
  data jsonb not null,
  origin text not null default 'human' check (origin in ('human', 'machine')),
  note text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (translation_id, version_no)
);

alter table public.content_translations
  add constraint content_translations_current_fk foreign key (current_version_id) references public.content_versions(id),
  add constraint content_translations_live_fk foreign key (live_version_id) references public.content_versions(id);

create table public.content_links (
  from_id uuid not null references public.content_items(id) on delete cascade,
  to_id uuid not null references public.content_items(id) on delete cascade,
  kind text not null default 'related' check (kind in ('related', 'member', 'article', 'backstory', 'profile')),
  primary key (from_id, to_id, kind),
  check (from_id <> to_id)
);

/* versions are immutable: only the author link may be cleared (when a user is deleted) */
create function public.content_versions_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.data is distinct from old.data
     or new.version_no <> old.version_no
     or new.translation_id <> old.translation_id
     or new.origin <> old.origin then
    raise exception 'Versions are immutable';
  end if;
  return new;
end; $$;
create trigger content_versions_no_edit before update on public.content_versions
  for each row execute function public.content_versions_guard();

create trigger content_items_updated before update on public.content_items
  for each row execute function public.set_updated_at();
create trigger content_translations_updated before update on public.content_translations
  for each row execute function public.set_updated_at();

/* ---------- copy existing cards ---------- */

insert into public.content_items (id, type, video_id, anchor_seconds, created_at, updated_at)
select id, 'card'::public.content_type, video_id, appears_at_seconds, created_at, updated_at
from public.cards;

insert into public.content_links (from_id, to_id, kind)
select card_id, related_card_id, 'related' from public.card_relations;

do $$
declare
  r record;
  t_id uuid; v1 uuid; v2 uuid;
  working jsonb;
  st public.workflow_status;
begin
  for r in select * from public.card_translations loop
    working := jsonb_build_object(
      'title', r.title, 'subtitle', r.subtitle, 'overview', to_jsonb(r.overview),
      'on_screen', r.on_screen, 'facts', r.facts, 'questions', to_jsonb(r.questions), 'sources', r.sources);

    st := case r.status::text
      when 'draft' then 'draft'::public.workflow_status
      when 'fact_check' then 'fact_check'::public.workflow_status
      when 'theology' then 'theology_review'::public.workflow_status
      else 'waiting_approval'::public.workflow_status end;

    insert into public.content_translations (item_id, locale, status)
    values (r.card_id, r.locale, st) returning id into t_id;

    if r.published is not null then
      insert into public.content_versions (translation_id, version_no, data, note)
      values (t_id, 1, r.published, 'Migrated live version') returning id into v1;

      if r.published = working then
        update public.content_translations
           set current_version_id = v1, live_version_id = v1, status = 'live' where id = t_id;
      else
        insert into public.content_versions (translation_id, version_no, data, note)
        values (t_id, 2, working, 'Migrated working version') returning id into v2;
        update public.content_translations
           set current_version_id = v2, live_version_id = v1 where id = t_id;
      end if;
    else
      insert into public.content_versions (translation_id, version_no, data, note)
      values (t_id, 1, working, 'Migrated working version') returning id into v1;
      update public.content_translations set current_version_id = v1 where id = t_id;
    end if;
  end loop;
end $$;

/* ---------- cards becomes the card-only extension of content_items ---------- */

alter table public.cards
  drop column video_id,
  drop column appears_at_seconds,
  drop column linked_article_id,
  drop column linked_extra_id;
alter table public.cards alter column id drop default;
alter table public.cards
  add constraint cards_item_fk foreign key (id) references public.content_items(id) on delete cascade;

/* ---------- access ---------- */

alter table public.content_items enable row level security;
alter table public.content_translations enable row level security;
alter table public.content_versions enable row level security;
alter table public.content_links enable row level security;

grant select, insert, update, delete on
  public.content_items, public.content_translations, public.content_versions, public.content_links
  to service_role;

/* ---------- atomic functions: change + audit entry in ONE transaction ---------- */

create or replace function public.content_save_version(
  p_item_id uuid, p_locale text, p_data jsonb, p_origin text, p_note text,
  p_actor_id uuid, p_actor_email text, p_actor_roles public.app_role[]
) returns public.content_translations
language plpgsql set search_path = '' as $$
declare
  t public.content_translations;
  v_id uuid;
  v_no integer;
  v_prev public.workflow_status;
  v_film uuid;
begin
  select video_id into v_film from public.content_items where id = p_item_id;
  if not found then raise exception 'Content item not found' using errcode = 'P0404'; end if;

  insert into public.content_translations (item_id, locale) values (p_item_id, p_locale)
  on conflict (item_id, locale) do nothing;

  select * into t from public.content_translations
   where item_id = p_item_id and locale = p_locale for update;

  v_prev := t.status;
  select coalesce(max(version_no), 0) + 1 into v_no
    from public.content_versions where translation_id = t.id;

  insert into public.content_versions (translation_id, version_no, data, origin, note, created_by)
  values (t.id, v_no, p_data, p_origin, p_note, p_actor_id)
  returning id into v_id;

  update public.content_translations
     set current_version_id = v_id, status = 'draft'
   where id = t.id returning * into t;

  insert into public.audit_log
    (actor_id, actor_email, actor_roles, action, entity_type, entity_id, film_id, summary, before, after)
  values
    (p_actor_id, p_actor_email, p_actor_roles, 'content.version.save', 'content_translation', t.id::text, v_film,
     format('Saved version %s (%s)', v_no, p_locale),
     jsonb_build_object('status', v_prev),
     jsonb_build_object('status', 'draft', 'version_no', v_no, 'origin', p_origin, 'note', p_note));

  return t;
end; $$;

create or replace function public.content_transition(
  p_translation_id uuid, p_action text, p_expected public.workflow_status, p_note text,
  p_actor_id uuid, p_actor_email text, p_actor_roles public.app_role[]
) returns public.content_translations
language plpgsql set search_path = '' as $$
declare
  t public.content_translations;
  v public.content_versions;
  v_prev public.workflow_status;
  v_to public.workflow_status;
  v_live uuid;
  v_film uuid;
begin
  select * into t from public.content_translations where id = p_translation_id for update;
  if not found then raise exception 'Translation not found' using errcode = 'P0404'; end if;
  if t.status <> p_expected then
    raise exception 'This item was changed by someone else. Reload and try again.' using errcode = 'P0409';
  end if;

  select video_id into v_film from public.content_items where id = t.item_id;
  select * into v from public.content_versions where id = t.current_version_id;
  v_prev := t.status;
  v_live := t.live_version_id;

  if p_action = 'advance' then
    if v.id is null then raise exception 'There is nothing to review yet' using errcode = 'P0409'; end if;
    if v.origin = 'machine' then
      raise exception 'Machine-translated drafts must be edited by a person before review' using errcode = 'P0422';
    end if;
    if t.status <> 'draft' and v.created_by is not null and v.created_by = p_actor_id then
      raise exception 'You cannot review or approve your own work' using errcode = 'P0403';
    end if;

    v_to := case t.status
      when 'draft' then 'fact_check'::public.workflow_status
      when 'fact_check' then 'theology_review'::public.workflow_status
      when 'theology_review' then 'waiting_approval'::public.workflow_status
      when 'waiting_approval' then 'live'::public.workflow_status
      else null end;
    if v_to is null then raise exception 'Already live' using errcode = 'P0409'; end if;
    if v_to = 'live' then v_live := t.current_version_id; end if;

  elsif p_action = 'request_change' then
    if t.status not in ('fact_check', 'theology_review', 'waiting_approval') then
      raise exception 'There is nothing to send back from this stage' using errcode = 'P0409';
    end if;
    v_to := 'draft';

  elsif p_action = 'unpublish' then
    if t.live_version_id is null then raise exception 'This item is not live' using errcode = 'P0409'; end if;
    v_live := null;
    v_to := case when t.status = 'live' then 'waiting_approval'::public.workflow_status else t.status end;

  else
    raise exception 'Unknown action' using errcode = 'P0409';
  end if;

  update public.content_translations
     set status = v_to, live_version_id = v_live
   where id = t.id returning * into t;

  insert into public.audit_log
    (actor_id, actor_email, actor_roles, action, entity_type, entity_id, film_id, summary, before, after)
  values
    (p_actor_id, p_actor_email, p_actor_roles, 'content.' || p_action, 'content_translation', t.id::text, v_film,
     format('%s: %s → %s', p_action, v_prev, v_to),
     jsonb_build_object('status', v_prev, 'version_no', v.version_no),
     jsonb_build_object('status', v_to, 'is_live', t.live_version_id is not null, 'note', p_note));

  return t;
end; $$;

revoke all on function public.content_save_version(uuid, text, jsonb, text, text, uuid, text, public.app_role[])
  from public, anon, authenticated;
revoke all on function public.content_transition(uuid, text, public.workflow_status, text, uuid, text, public.app_role[])
  from public, anon, authenticated;
grant execute on function public.content_save_version(uuid, text, jsonb, text, text, uuid, text, public.app_role[]) to service_role;
grant execute on function public.content_transition(uuid, text, public.workflow_status, text, uuid, text, public.app_role[]) to service_role;