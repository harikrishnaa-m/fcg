import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    alter table public.episodes
      add column if not exists video_id uuid unique references public.videos(id);

    create or replace function public.sync_episode_video()
    returns trigger language plpgsql as $$
    declare ms int := nullif(round(new.duration_seconds * 1000), 0);
    begin
      if new.video_id is null then
        insert into public.videos (title, slug, status, listed, runtime_ms, media_asset_id)
        values (new.title, 'episode-' || new.id, 'draft', false, ms, new.media_asset_id)
        on conflict (slug) do update set title = excluded.title
        returning id into new.video_id;
      else
        update public.videos
           set title = new.title,
               runtime_ms = coalesce(ms, runtime_ms),
               media_asset_id = new.media_asset_id
         where id = new.video_id;
      end if;
      return new;
    end $$;

    drop trigger if exists episode_video on public.episodes;
    create trigger episode_video before insert or update on public.episodes
      for each row execute function public.sync_episode_video();

    -- creates the hidden film rows for existing episodes
    update public.episodes set title = title;
  `);
}

export async function down(knex: Knex): Promise<void> {
  // the hidden videos rows are kept, so scenes and cards are not lost
  await knex.raw(`
    drop trigger if exists episode_video on public.episodes;
    drop function if exists public.sync_episode_video();
    alter table public.episodes drop column if exists video_id;
  `);
}
