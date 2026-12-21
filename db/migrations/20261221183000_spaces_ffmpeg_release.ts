import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    alter table public.media_assets
      add column if not exists source_kind text check (source_kind in ('video','audio')),
      add column if not exists source_object_key text,
      add column if not exists original_filename text,
      add column if not exists content_type text,
      add column if not exists status text not null default 'processing',
      add column if not exists duration_seconds numeric,
      add column if not exists error_message text;

    create table if not exists public.audio_tracks (
      id uuid primary key default gen_random_uuid(),
      film_id uuid not null references public.videos(id) on delete cascade,
      media_asset_id uuid not null references public.media_assets(id) on delete restrict,
      language text not null check (language ~ '^[a-z]{2,3}(-[A-Za-z0-9]+){0,1}$'),
      label text not null check (length(label) between 1 and 120),
      is_default boolean not null default false,
      created_at timestamptz not null default now(),
      unique (film_id, language)
    );
    create index if not exists audio_tracks_film_idx on public.audio_tracks(film_id);

    create table if not exists public.encoding_jobs (
      id uuid primary key default gen_random_uuid(),
      film_id uuid not null references public.videos(id) on delete cascade,
      source_video_id uuid not null references public.media_assets(id),
      status text not null default 'queued' check (status in ('queued','processing','completed','failed')),
      output_prefix text,
      error_message text,
      attempts integer not null default 0,
      created_at timestamptz not null default now(),
      started_at timestamptz,
      completed_at timestamptz
    );
    create index if not exists encoding_jobs_poll_idx on public.encoding_jobs(status, created_at);

    create table if not exists public.film_releases (
      id uuid primary key default gen_random_uuid(),
      film_id uuid not null references public.videos(id) on delete cascade,
      version integer not null,
      status text not null default 'draft' check (status in ('draft','published')),
      master_object_key text not null,
      cdn_master_url text not null,
      encoding_job_id uuid references public.encoding_jobs(id),
      published_at timestamptz,
      created_at timestamptz not null default now(),
      unique (film_id, version)
    );
    create unique index if not exists film_releases_published_idx
      on public.film_releases(film_id) where status = 'published';
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    drop table if exists public.film_releases;
    drop table if exists public.encoding_jobs;
    drop table if exists public.audio_tracks;
    alter table public.media_assets
      drop column if exists source_kind, drop column if exists source_object_key,
      drop column if exists original_filename, drop column if exists content_type,
      drop column if exists error_message;
  `);
}
