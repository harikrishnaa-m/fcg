import fs from "fs";
import path from "path";
import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  const sql = fs.readFileSync(
    path.join(__dirname, "../sql/content_model.sql"),
    "utf8"
  );
  // Knex treats ? as a bind placeholder. The SQL contains one in a regex, so escape it.
  await knex.raw(sql.replace(/\?/g, "\\?"));
}

export async function down(): Promise<void> {}
