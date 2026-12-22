import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    -- the pipeline tables were created without RLS, so the anon key could read
    -- and write them through PostgREST; only the service role uses them
    alter table public.audio_tracks enable row level security;
    alter table public.encoding_jobs enable row level security;
    alter table public.film_releases enable row level security;

    -- the worker beats this while it encodes, so a crashed worker's job can be found
    alter table public.encoding_jobs
      add column if not exists heartbeat_at timestamptz;

    -- swap the published release in one transaction, so a film is never left
    -- with no published release when the second step fails
    create or replace function public.publish_film_release(p_film_id uuid, p_release_id uuid)
    returns public.film_releases
    language plpgsql
    as $$
    declare
      r public.film_releases;
    begin
      select * into r from public.film_releases
        where id = p_release_id and film_id = p_film_id
        for update;
      if not found then
        raise exception 'release_not_found' using errcode = 'P0002';
      end if;
      if r.status <> 'draft' then
        raise exception 'release_not_draft' using errcode = 'P0001';
      end if;

      update public.film_releases set status = 'draft'
        where film_id = p_film_id and status = 'published';
      update public.film_releases
        set status = 'published', published_at = now()
        where id = p_release_id
        returning * into r;
      return r;
    end; $$;

    revoke all on function public.publish_film_release(uuid, uuid)
      from public, anon, authenticated;
    grant execute on function public.publish_film_release(uuid, uuid)
      to service_role;
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    drop function if exists public.publish_film_release(uuid, uuid);
    alter table public.encoding_jobs drop column if exists heartbeat_at;
    alter table public.film_releases disable row level security;
    alter table public.encoding_jobs disable row level security;
    alter table public.audio_tracks disable row level security;
  `);
}
