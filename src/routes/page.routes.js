import { Router } from "express";
import rateLimit from "express-rate-limit";
import { getPage, listPages, sendContactMessage } from "../controllers/page.controllers.js";
import { getFeaturedProfiles } from "../controllers/discovery.controllers.js";

// Public: the website reads its pages from here, no account needed.
const router = Router();

const contactLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many messages, please try again later" },
});

router.route("/").get(listPages);
router.route("/contact").post(contactLimiter, sendContactMessage);
router.route("/featured-profiles").get(getFeaturedProfiles); // before /:slug
router.route("/:slug").get(getPage);

export default router;
