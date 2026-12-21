import Mux from "@mux/mux-node";
import { env } from "./env";

export const mux = new Mux({
  // Legacy routes remain available when configured; Spaces is the production path.
  tokenId: env.MUX_TOKEN_ID ?? "",
  tokenSecret: env.MUX_TOKEN_SECRET ?? "",
});
