import "dotenv/config";
import { z } from "zod";

const schema = z.object({
  PORT: z.coerce.number().default(5000),
  CORS_ORIGINS: z.string().default("*"),
  SUPABASE_URL: z.string().url(),
  SUPABASE_ANON_KEY: z.string().min(1),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  MUX_TOKEN_ID: z.string().min(1),
  MUX_TOKEN_SECRET: z.string().min(1),
  MUX_SIGNING_KEY: z.string().min(1),
  MUX_PRIVATE_KEY: z.string().min(1),
  MUX_WEBHOOK_SECRET: z.string().optional(),
  MT_PROVIDER: z.enum(["none", "deepl", "google", "anthropic"]).default("none"),
  MT_API_KEY: z.string().optional(),
  MT_MODEL: z.string().default("claude-sonnet-5-5"),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error(
    "Invalid environment variables:",
    parsed.error.flatten().fieldErrors
  );
  process.exit(1);
}
export const env = parsed.data;
