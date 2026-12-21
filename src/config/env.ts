import "dotenv/config";
import { z } from "zod";

const schema = z.object({
  PORT: z.coerce.number().default(5000),
  // reverse proxies in front of the API (Caddy on the VPS = 1); 0 when exposed directly
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  CORS_ORIGINS: z.string().default("*"),
  SUPABASE_URL: z.string().url(),
  SUPABASE_ANON_KEY: z.string().min(1),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  MUX_TOKEN_ID: z.string().min(1).optional(),
  MUX_TOKEN_SECRET: z.string().min(1).optional(),
  MUX_SIGNING_KEY: z.string().min(1).optional(),
  MUX_PRIVATE_KEY: z.string().min(1).optional(),
  MUX_WEBHOOK_SECRET: z.string().optional(),
  DO_SPACES_ENDPOINT: z.string().url().optional(),
  DO_SPACES_REGION: z.string().min(1).default("nyc3"),
  DO_SPACES_BUCKET: z.string().min(1).optional(),
  DO_SPACES_KEY: z.string().min(1).optional(),
  DO_SPACES_SECRET: z.string().min(1).optional(),
  DO_SPACES_CDN_URL: z.string().url().optional(),
  MT_PROVIDER: z.enum(["none", "deepl", "google", "anthropic"]).default("none"),
  MT_API_KEY: z.string().optional(),
  MT_MODEL: z.string().default("claude-sonnet-5-5"),
});

// an empty line such as `MUX_TOKEN_ID=` in .env means "not set", not ""
const definedEnv = Object.fromEntries(
  Object.entries(process.env).filter(([, value]) => value !== undefined && value.trim() !== "")
);
const parsed = schema.safeParse(definedEnv);
if (!parsed.success) {
  console.error(
    "Invalid environment variables:",
    parsed.error.flatten().fieldErrors
  );
  process.exit(1);
}
export const env = parsed.data;

export function spacesConfig() {
  const values = {
    endpoint: env.DO_SPACES_ENDPOINT,
    region: env.DO_SPACES_REGION,
    bucket: env.DO_SPACES_BUCKET,
    accessKeyId: env.DO_SPACES_KEY,
    secretAccessKey: env.DO_SPACES_SECRET,
    cdnUrl: env.DO_SPACES_CDN_URL,
  };
  if (Object.values(values).some((value) => !value))
    throw new Error(
      "DigitalOcean Spaces is not configured; set DO_SPACES_ENDPOINT, DO_SPACES_BUCKET, DO_SPACES_KEY, DO_SPACES_SECRET and DO_SPACES_CDN_URL"
    );
  return values as {
    endpoint: string;
    region: string;
    bucket: string;
    accessKeyId: string;
    secretAccessKey: string;
    cdnUrl: string;
  };
}
