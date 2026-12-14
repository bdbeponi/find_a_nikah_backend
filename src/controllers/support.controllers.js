import mongoose from "mongoose";
import { asyncHandler } from "../utils/asyncHandler.js";
import { SUPPORT_STAFF_ROLES } from "../constants.js";
import { ApiError } from "../utils/apiError.js";
import { ApiResponse } from "../utils/apiResponse.js";
import { SupportTicket } from "../models/supportTicket.model.js";
import { getPagination, buildPaginationMeta } from "../utils/pagination.js";
import { emitToUser, emitToRoom } from "../socket/emit.js";
import { notify } from "../services/notification.service.js";
import {
  SUPPORT_TICKET_CATEGORIES,
  SUPPORT_TICKET_PRIORITIES,
  SUPPORT_TICKET_STATUSES,
} from "../constants.js";

/**
 * POST /api/v1/support/tickets
 * Create a new support ticket
 */
const createTicket = asyncHandler(async (req, res) => {
  const { subject, category = "general", priority = "medium", text, message, attachments = [] } = req.body;
  const initialText = (text || message || "").trim();

  if (!subject || !subject.trim()) {
    throw new ApiError(400, "Subject is required");
  }

  if (!initialText) {
    throw new ApiError(400, "Initial message text is required");
  }

  if (category && !SUPPORT_TICKET_CATEGORIES.includes(category)) {
    throw new ApiError(400, `Invalid category. Must be one of: ${SUPPORT_TICKET_CATEGORIES.join(", ")}`);
  }

  if (priority && !SUPPORT_TICKET_PRIORITIES.includes(priority)) {
    throw new ApiError(400, `Invalid priority. Must be one of: ${SUPPORT_TICKET_PRIORITIES.join(", ")}`);
  }

  const initialMsg = {
    senderId: req.user._id,
    senderRole: "user",
    senderName: req.user.fullName || "User",
    text: initialText,
    attachments: Array.isArray(attachments) ? attachments : [],
  };

  const ticket = await SupportTicket.create({
    userId: req.user._id,
    subject: subject.trim(),
    category,
    priority,
    status: "open",
    messages: [initialMsg],
    lastMessageAt: new Date(),
    lastMessagePreview: initialText.slice(0, 150),
  });

  const payload = ticket.toObject();

  // Realtime socket notifications
  emitToUser(req.user._id, "ticket:created", payload);
  emitToRoom("admin_support_room", "ticket:new", payload);

  return res
    .status(201)
    .json(new ApiResponse(201, payload, "Support ticket created successfully"));
});

/**
 * GET /api/v1/support/tickets
 * List all tickets for the logged-in user
 */
const getMyTickets = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination(req.query);

  const filter = { userId: req.user._id };
  if (req.query.status && SUPPORT_TICKET_STATUSES.includes(req.query.status)) {
    filter.status = req.query.status;
  }

  const [tickets, totalCount] = await Promise.all([
    SupportTicket.find(filter)
      .sort({ lastMessageAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    SupportTicket.countDocuments(filter),
  ]);

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        tickets,
        pagination: buildPaginationMeta({ page, limit, totalCount }),
        totalCount,
      },
      "Your support tickets"
    )
  );
});

/**
 * GET /api/v1/support/tickets/:id
 * Get ticket details and conversation thread
 */
const getTicketById = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    throw new ApiError(400, "Invalid ticket ID");
  }

  const ticket = await SupportTicket.findById(id)
    .populate("userId", "fullName email isVerified gender")
    .populate("assignedTo", "fullName")
    .lean();

  if (!ticket) {
    throw new ApiError(404, "Support ticket not found");
  }

  const isOwner = String(ticket.userId?._id || ticket.userId) === String(req.user._id);
  const isAdmin = SUPPORT_STAFF_ROLES.includes(req.user.role);

  if (!isOwner && !isAdmin) {
    throw new ApiError(403, "You do not have access to this ticket");
  }

  return res
    .status(200)
    .json(new ApiResponse(200, ticket, "Support ticket details"));
});

/**
 * POST /api/v1/support/tickets/:id/messages
 * Add a reply message to a support ticket
 */
const addTicketMessage = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { text, message, attachments = [] } = req.body;
  const msgText = (text || message || "").trim();

  if (!mongoose.isValidObjectId(id)) {
    throw new ApiError(400, "Invalid ticket ID");
  }

  if (!msgText && (!Array.isArray(attachments) || !attachments.length)) {
    throw new ApiError(400, "Message text or attachment is required");
  }

  const ticket = await SupportTicket.findById(id);
  if (!ticket) {
    throw new ApiError(404, "Support ticket not found");
  }

  const isOwner = String(ticket.userId) === String(req.user._id);
  const isAdmin = SUPPORT_STAFF_ROLES.includes(req.user.role);

  if (!isOwner && !isAdmin) {
    throw new ApiError(403, "You do not have access to this ticket");
  }

  const senderRole = isAdmin && !isOwner ? "support" : "user";
  const newMsg = {
    senderId: req.user._id,
    senderRole,
    senderName: req.user.fullName || (senderRole === "support" ? "Support Agent" : "User"),
    text: msgText,
    attachments: Array.isArray(attachments) ? attachments : [],
    createdAt: new Date(),
  };

  ticket.messages.push(newMsg);
  ticket.lastMessageAt = new Date();
  ticket.lastMessagePreview = msgText.slice(0, 150);

  if (senderRole === "user") {
    if (ticket.status === "waiting_for_user" || ticket.status === "resolved") {
      ticket.status = "open";
    }
  } else {
    ticket.status = "waiting_for_user";
  }

  await ticket.save();

  const addedMessage = ticket.messages[ticket.messages.length - 1];
  const payload = {
    ticketId: ticket._id,
    ticketNumber: ticket.ticketNumber,
    message: addedMessage,
    status: ticket.status,
  };

  // Realtime emit
  emitToRoom("ticket:" + ticket._id, "ticket:message", payload);
  emitToRoom("ticket:" + ticket._id, "support:message", payload);

  if (senderRole === "support") {
    emitToUser(ticket.userId, "ticket:message", payload);
    await notify({
      userId: ticket.userId,
      type: "support_reply",
      title: "Support Ticket Reply",
      body: msgText.slice(0, 120),
      data: { ticketId: ticket._id, ticketNumber: ticket.ticketNumber },
    });
  } else {
    emitToRoom("admin_support_room", "ticket:message", payload);
  }

  return res
    .status(201)
    .json(new ApiResponse(201, payload, "Reply sent successfully"));
});

/**
 * PATCH /api/v1/support/tickets/:id/status
 * Update ticket status (e.g. resolve/close)
 */
const updateTicketStatus = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { status } = req.body;

  if (!mongoose.isValidObjectId(id)) {
    throw new ApiError(400, "Invalid ticket ID");
  }

  if (!status || !SUPPORT_TICKET_STATUSES.includes(status)) {
    throw new ApiError(400, `Invalid status. Must be one of: ${SUPPORT_TICKET_STATUSES.join(", ")}`);
  }

  const ticket = await SupportTicket.findById(id);
  if (!ticket) {
    throw new ApiError(404, "Support ticket not found");
  }

  const isOwner = String(ticket.userId) === String(req.user._id);
  const isAdmin = SUPPORT_STAFF_ROLES.includes(req.user.role);

  if (!isOwner && !isAdmin) {
    throw new ApiError(403, "Access denied");
  }

  // Users can only close their own tickets
  if (!isAdmin && status !== "closed") {
    throw new ApiError(403, "Users can only set ticket status to 'closed'");
  }

  ticket.status = status;
  await ticket.save();

  const payload = { ticketId: ticket._id, status: ticket.status };
  emitToRoom("ticket:" + ticket._id, "ticket:status_changed", payload);
  emitToUser(ticket.userId, "ticket:status_changed", payload);
  emitToRoom("admin_support_room", "ticket:status_changed", payload);

  return res
    .status(200)
    .json(new ApiResponse(200, { ticketId: ticket._id, status: ticket.status }, "Ticket status updated"));
});

/**
 * GET /api/v1/support/admin/tickets
 * Admin/Support agent view of all tickets
 */
const adminListTickets = asyncHandler(async (req, res) => {
  if (!SUPPORT_STAFF_ROLES.includes(req.user.role)) {
    throw new ApiError(403, "Access restricted to support staff");
  }

  const { page, limit, skip } = getPagination(req.query);
  const filter = {};

  if (req.query.status && SUPPORT_TICKET_STATUSES.includes(req.query.status)) {
    filter.status = req.query.status;
  }
  if (req.query.category && SUPPORT_TICKET_CATEGORIES.includes(req.query.category)) {
    filter.category = req.query.category;
  }
  if (req.query.priority && SUPPORT_TICKET_PRIORITIES.includes(req.query.priority)) {
    filter.priority = req.query.priority;
  }
  if (req.query.userId && mongoose.isValidObjectId(req.query.userId)) {
    filter.userId = req.query.userId;
  }

  const [tickets, totalCount] = await Promise.all([
    SupportTicket.find(filter)
      .sort({ lastMessageAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate("userId", "fullName email isVerified gender")
      .populate("assignedTo", "fullName")
      .lean(),
    SupportTicket.countDocuments(filter),
  ]);

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        tickets,
        pagination: buildPaginationMeta({ page, limit, totalCount }),
        totalCount,
      },
      "All support tickets"
    )
  );
});

export {
  createTicket,
  getMyTickets,
  getTicketById,
  addTicketMessage,
  updateTicketStatus,
  adminListTickets,
};
