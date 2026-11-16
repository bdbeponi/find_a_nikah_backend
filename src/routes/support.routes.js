import { Router } from "express";
import { verifyJWT } from "../middlewares/auth.middlewares.js";
import {
  createTicket,
  getMyTickets,
  getTicketById,
  addTicketMessage,
  updateTicketStatus,
  adminListTickets,
} from "../controllers/support.controllers.js";

const router = Router();

router.use(verifyJWT);

router.route("/tickets").post(createTicket).get(getMyTickets);
router.route("/tickets/:id").get(getTicketById);
router.route("/tickets/:id/messages").post(addTicketMessage);
router.route("/tickets/:id/replies").get(getTicketById).post(addTicketMessage);
router.route("/tickets/:id/status").patch(updateTicketStatus);
router.route("/admin/tickets").get(adminListTickets);

export default router;
