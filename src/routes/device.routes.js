import { Router } from "express";
import { verifyJWT } from "../middlewares/auth.middlewares.js";
import { registerDevice, unregisterDevice } from "../controllers/device.controllers.js";

const router = Router();
router.use(verifyJWT);

router.route("/").post(registerDevice).delete(unregisterDevice);
router.route("/fcm-token").post(registerDevice);
router.route("/token").post(registerDevice);
router.route("/:token").delete(unregisterDevice);

export default router;

