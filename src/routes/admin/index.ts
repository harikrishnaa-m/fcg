import { Router } from "express";
import { requireAuth, requireAdmin } from "../../middleware/auth";
import catalog from "./catalog.routes";
import media from "./media.routes";
import uploads from "./uploads.routes";

const router = Router();
router.use(requireAuth, requireAdmin); // applied once for everything below
router.use(catalog);
router.use("/media", media);
router.use("/uploads", uploads);

export default router;
