// import { createClient } from "@supabase/supabase-js";
// import "dotenv/config";

// export const supabaseAdmin = createClient(
//   process.env.SUPABASE_URL!,
//   process.env.SUPABASE_SERVICE_ROLE_KEY!,
//   { auth: { persistSession: false } }
// );

// export const supabaseAnon = createClient(
//   process.env.SUPABASE_URL!,
//   process.env.SUPABASE_ANON_KEY!,
//   { auth: { persistSession: false } }
// );

import { createClient } from "@supabase/supabase-js";
import { env } from "./env";

const opts = {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
    detectSessionInUrl: false,
  },
};

export const supabaseAdmin = createClient(
  env.SUPABASE_URL,
  env.SUPABASE_SERVICE_ROLE_KEY,
  opts
);

// A new client per call, so no user's session is ever kept in memory
export const anonClient = () =>
  createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, opts);
