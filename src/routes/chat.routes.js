import { Router } from "express";
import { verifyJWT } from "../middlewares/auth.middlewares.js";
import { upload } from "../middlewares/multer.middlewares.js";
import {
  listConversations,
  getConversationById,
  openConversation,
  listMessages,
  getMessageById,
  sendMessage,
  markRead,
  markDelivered,
  markMessageRead,
  markMessageDelivered,
  muteConversation,
  clearChat,
  setArchived,
  deleteMessage,
  getUnreadCount,
  getMySettings,
  updateMySettings,
  uploadBlockedContacts,
  pauseProfile,
  resetDeck,
} from "../controllers/chat.controllers.js";
import { deleteAccount } from "../controllers/auth.controllers.js";

// Flexible upload handler accepting "image", "audio", "file", or "attachment"
export const messageUpload = (req, res, next) => {
  upload.any()(req, res, (err) => {
    if (err) return next(err);
    if (Array.isArray(req.files) && req.files.length > 0) {
      req.file = req.files[0];
    }
    next();
  });
};

// One router per prefix - see the note in interaction.routes.js for why these
// are not a single router mounted at the version root.

export const conversationRouter = Router();
conversationRouter.use(verifyJWT);

conversationRouter.route("/").get(listConversations);
conversationRouter.route("/:userId").post(openConversation);
conversationRouter.route("/:id").get(getConversationById);

conversationRouter
  .route("/:id/messages")
  .get(listMessages)
  .post(messageUpload, sendMessage)
  .delete(clearChat);

conversationRouter.route("/:id/read").patch(markRead);
conversationRouter.route("/:id/seen").patch(markRead);
conversationRouter.route("/:id/delivered").patch(markDelivered);
conversationRouter.route("/:id/archive").patch(setArchived);
conversationRouter.route("/:id/mute").patch(muteConversation);

export const messageRouter = Router();
messageRouter.use(verifyJWT);

// Generic /api/v1/messages collection endpoints
messageRouter
  .route("/")
  .get(listMessages)
  .post(messageUpload, sendMessage);

// Before /:id, or "unread-count" is read as a message id
messageRouter.route("/unread-count").get(getUnreadCount);

// Specific message endpoints
messageRouter.route("/:id").get(getMessageById).delete(deleteMessage);
messageRouter.route("/:id/read").patch(markMessageRead);
messageRouter.route("/:id/seen").patch(markMessageRead);
messageRouter.route("/:id/delivered").patch(markMessageDelivered);

import { getMyFeedAuthor } from "../controllers/feed.controllers.js";

export const meRouter = Router();
meRouter.use(verifyJWT);
meRouter.route("/feed-author").get(getMyFeedAuthor);
meRouter.route("/").get(async (req, res) => {
  const user = req.user;
  const entitlements = await (await import("../services/entitlement.service.js")).getEntitlements(user._id);
  const { Conversation } = await import("../models/conversation.model.js");
  const { ApiResponse } = await import("../utils/apiResponse.js");
  const activeCount = await Conversation.countDocuments({
    participants: user._id,
    archivedBy: { $ne: user._id },
  });
  const slotLimit = entitlements.isSubscribed ? 10 : 5;
  return res.status(200).json(new ApiResponse(200, {
    user,
    chatSlots: { limit: slotLimit, used: activeCount },
    entitlements,
  }, "Current user"));
});
meRouter.route("/settings").get(getMySettings).patch(updateMySettings);
meRouter.route("/blocked-contacts").post(uploadBlockedContacts);
meRouter.route("/pause").post(pauseProfile);
meRouter.route("/reset-deck").post(resetDeck);
meRouter.route("/").delete(deleteAccount);
