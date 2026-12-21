import express from "express";
import cors from "cors";
import helmet from "helmet";
// import rateLimit from "express-rate-limit";
import { rateLimit } from "express-rate-limit";
import { env } from "./config/env";
import authRoutes from "./routes/auth.routes";
import catalogRoutes from "./routes/catalog.routes";
import playbackRoutes from "./routes/playback.routes";
import webhookRoutes from "./routes/webhooks.routes";
import adminRoutes from "./routes/admin";
import { notFound, errorHandler } from "./middleware/error";
import contentPublicRoutes from "./routes/content.public.routes";
import filmPublicRoutes from "./routes/film.public.routes";
import timelinePublicRoutes from "./routes/timeline.public.routes";

const app = express();
// behind a proxy, req.ip (rate limits, audit log) must come from X-Forwarded-For
app.set("trust proxy", env.TRUST_PROXY || false);

app.use(helmet());
app.use(
  cors({ origin: env.CORS_ORIGINS === "*" ? "*" : env.CORS_ORIGINS.split(",") })
);

app.use("/api/webhooks", webhookRoutes); // needs the raw body: before express.json()
app.use(express.json({ limit: "1mb" }));

app.get("/health", (_req, res) => res.json({ status: "ok" }));

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 50,
  standardHeaders: true,
  legacyHeaders: false,
});
app.use("/api/auth", authLimiter, authRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api", contentPublicRoutes); // owns the public /ui-text route
app.use("/api", timelinePublicRoutes);
app.use("/api", filmPublicRoutes);
app.use("/api", catalogRoutes);
app.use("/api", playbackRoutes);

app.use(notFound);
app.use(errorHandler);

export default app;
