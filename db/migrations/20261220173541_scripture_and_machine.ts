import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    create table public.bible_versions (
      code text primary key check (code ~ '^[A-Z0-9_-]{2,20}$'),
      name text not null,
      locale text not null check (locale ~ '^[a-z]{2,3}(-[A-Za-z0-9]+){0,1}$'),
      license_kind text not null check (license_kind in ('public_domain', 'licensed')),
      license_holder text,
      license_reference text,
      license_expires_on date,
      terms_url text,
      attribution text,
      max_verses_per_passage integer check (max_verses_per_passage >= 1),
      book_names jsonb not null default '{}',
      is_default boolean not null default false,
      active boolean not null default false,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      constraint licensed_needs_details check (
        license_kind = 'public_domain' or (license_holder is not null and license_reference is not null)
      )
    );
    create unique index bible_versions_one_default_per_locale on public.bible_versions (locale) where is_default;

    create table public.bible_verses (
      version_code text not null references public.bible_versions(code) on delete cascade on update cascade,
      book text not null,
      chapter integer not null check (chapter >= 1),
      verse integer not null check (verse >= 1),
      text text not null,
      primary key (version_code, book, chapter, verse)
    );

    create trigger bible_versions_updated before update on public.bible_versions
      for each row execute function public.set_updated_at();

    alter table public.bible_versions enable row level security;
    alter table public.bible_verses enable row level security;
    grant select, insert, update, delete on public.bible_versions, public.bible_verses to service_role;
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    drop table if exists public.bible_verses;
    drop table if exists public.bible_versions;
  `);
}
