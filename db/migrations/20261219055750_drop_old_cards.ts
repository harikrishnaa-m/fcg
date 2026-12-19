import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    drop table public.card_reviews;
    drop table public.card_translations;
    drop table public.card_relations;
    drop type public.card_status;
  `);
}

export async function down(): Promise<void> {}
