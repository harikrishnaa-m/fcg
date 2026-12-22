import app from "./app";
import { env } from "./config/env";

const server = app.listen(env.PORT, () => console.log(`API running on port ${env.PORT}`));

// let in-flight requests finish when Docker stops or replaces the container
function shutdown(signal: string) {
  console.log(`${signal} received, closing the API`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
