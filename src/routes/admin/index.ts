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

const router = Router();
router.use(requireAuth, requireStaff, auditWrites);

router.use(users);
// router.use(cards); // must come before catalog: it owns /videos/:videoId/cards
router.use(content);
router.use(preview);
router.use(catalog);
router.use("/media", requirePermission("film:write"), media);
router.use(
  "/uploads",
  requirePermission("film:write", "content:write"),
  uploads
);

export default router;
