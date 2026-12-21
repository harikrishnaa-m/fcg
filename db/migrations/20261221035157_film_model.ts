import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    alter type public.content_type add value if not exists 'topic';

    create type public.release_status as enum ('in_the_making', 'released');

    create table public.film_seasons (
      id uuid primary key default gen_random_uuid(),
      slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
      number integer not null unique check (number >= 1),
      title text not null,
      status public.content_status not null default 'draft',
      sort_order integer not null default 0,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );

    create table public.film_season_translations (
      season_id uuid not null references public.film_seasons(id) on delete cascade,
      locale text not null check (locale ~ '^[a-z]{2,3}(-[A-Za-z0-9]+){0,1}$'),
      title text not null check (length(title) between 1 and 200),
      description text check (length(description) <= 2000),
      primary key (season_id, locale)
    );

    alter table public.videos
      add column film_season_id uuid references public.film_seasons(id) on delete set null,
      add column season_order integer check (season_order >= 0),
      add column featured boolean not null default false,
      add column listed boolean not null default false,
      add column release_status public.release_status not null default 'in_the_making',
      add column release_date date,
      add column runtime_ms integer check (runtime_ms > 0);
    create unique index videos_one_featured on public.videos (featured) where featured;
    create index on public.videos (film_season_id, season_order);

    create table public.film_translations (
      video_id uuid not null references public.videos(id) on delete cascade,
      locale text not null check (locale ~ '^[a-z]{2,3}(-[A-Za-z0-9]+){0,1}$'),
      title text not null check (length(title) between 1 and 200),
      tagline text check (length(tagline) <= 300),
      synopsis text check (length(synopsis) <= 5000),
      timeline_label text check (length(timeline_label) <= 120),
      updated_at timestamptz not null default now(),
      primary key (video_id, locale)
    );

    create table public.film_cast (
      video_id uuid not null references public.videos(id) on delete cascade,
      person_id uuid not null references public.content_items(id) on delete cascade,
      character_name text check (length(character_name) <= 200),
      billing_order integer not null default 0 check (billing_order >= 0),
      primary key (video_id, person_id)
    );

    create table public.scenes (
      id uuid primary key default gen_random_uuid(),
      video_id uuid not null references public.videos(id) on delete cascade,
      start_ms integer not null check (start_ms >= 0),
      end_ms integer not null,
      created_by uuid references public.profiles(id) on delete set null,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      constraint scene_range check (end_ms > start_ms)
    );
    create index on public.scenes (video_id, start_ms);

    create table public.scene_translations (
      scene_id uuid not null references public.scenes(id) on delete cascade,
      locale text not null check (locale ~ '^[a-z]{2,3}(-[A-Za-z0-9]+){0,1}$'),
      title text not null check (length(title) between 1 and 200),
      primary key (scene_id, locale)
    );

    alter table public.content_items
      add column scene_id uuid references public.scenes(id) on delete set null;
    create index on public.content_items (scene_id);

    create table public.watch_progress (
      user_id uuid not null references public.profiles(id) on delete cascade,
      video_id uuid not null references public.videos(id) on delete cascade,
      position_ms integer not null check (position_ms >= 0),
      duration_ms integer check (duration_ms > 0),
      completed boolean not null default false,
      updated_at timestamptz not null default now(),
      primary key (user_id, video_id)
    );
    create index on public.watch_progress (user_id, updated_at desc);

    create trigger film_seasons_updated before update on public.film_seasons
      for each row execute function public.set_updated_at();
    create trigger film_translations_updated before update on public.film_translations
      for each row execute function public.set_updated_at();
    create trigger scenes_updated before update on public.scenes
      for each row execute function public.set_updated_at();
    create trigger watch_progress_updated before update on public.watch_progress
      for each row execute function public.set_updated_at();

    alter table public.film_seasons enable row level security;
    alter table public.film_season_translations enable row level security;
    alter table public.film_translations enable row level security;
    alter table public.film_cast enable row level security;
    alter table public.scenes enable row level security;
    alter table public.scene_translations enable row level security;
    alter table public.watch_progress enable row level security;

    grant select, insert, update, delete on
      public.film_seasons, public.film_season_translations, public.film_translations,
      public.film_cast, public.scenes, public.scene_translations, public.watch_progress
      to service_role;
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    drop table if exists public.watch_progress;
    alter table public.content_items drop column if exists scene_id;
    drop table if exists public.scene_translations;
    drop table if exists public.scenes;
    drop table if exists public.film_cast;
    drop table if exists public.film_translations;
    drop index if exists public.videos_one_featured;
    alter table public.videos
      drop column if exists film_season_id, drop column if exists season_order,
      drop column if exists featured, drop column if exists listed,
      drop column if exists release_status, drop column if exists release_date,
      drop column if exists runtime_ms;
    drop table if exists public.film_season_translations;
    drop table if exists public.film_seasons;
    drop type if exists public.release_status;
  `);
}
