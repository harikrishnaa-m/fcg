// import { Router } from "express";
// import { requireAuth, requireAdmin } from "../../middleware/auth";
// import catalog from "./catalog.routes";
// import media from "./media.routes";
// import uploads from "./uploads.routes";
// import cards from "./cards.routes";
// const router = Router();
// router.use(requireAuth, requireAdmin); // applied once for everything below
// router.use(catalog);
// router.use(cards);
// router.use("/media", media);
// router.use("/uploads", uploads);

// export default router;

import { Router } from "express";
import {
  requireAuth,
  requireStaff,
  requirePermission,
} from "../../middleware/auth";
import { auditWrites } from "../../services/audit";
import users from "./users.routes";
// import cards from "./cards.routes";
import catalog from "./catalog.routes";
import media from "./media.routes";
import uploads from "./uploads.routes";
import content from "./content.routes";
import preview from "./preview.routes";
import review from "./review.routes";
// import placement from "./placement.routes";
import timeline from "./timeline.routes";
import subtitles from "./subtitles.routes";
import scripture from "./scripture.routes";
import films from "./films.routes";
import scenes from "./scenes.routes";
import mt from "./mt.routes";
import releases from "./releases.routes";
import previewPlay from "./previewPlay.routes";

const router = Router();
router.use(requireAuth, requireStaff, auditWrites);

router.use(users);
// router.use(cards); // must come before catalog: it owns /videos/:videoId/cards
router.use(content);
router.use(preview);
router.use(previewPlay);
router.use(catalog);
// router.use(placement);
router.use(timeline);
router.use(subtitles);
router.use(films);
router.use(scenes);
router.use(scripture);
router.use(mt);
router.use("/media", requirePermission("film:write"), media);
router.use("/releases", requirePermission("film:write"), releases);
router.use(
  "/uploads",
  requirePermission("film:write", "content:write"),
  uploads
);
router.use(
  "/review",
  requirePermission("review:fact_check", "review:theology", "content:approve"),
  review
);

export default router;
