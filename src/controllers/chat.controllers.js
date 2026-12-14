import mongoose from "mongoose";
import { asyncHandler } from "../utils/asyncHandler.js";
import { ApiError } from "../utils/apiError.js";
import { ApiResponse } from "../utils/apiResponse.js";
import { Conversation } from "../models/conversation.model.js";
import { Message } from "../models/message.model.js";
import { Match } from "../models/match.model.js";
import { User } from "../models/user.model.js";
import { Block } from "../models/block.model.js";
import { isBlockedBetween, getBlockStatusBetween } from "../services/block.service.js";
import { getEntitlements } from "../services/entitlement.service.js";
import { notify } from "../services/notification.service.js";
import { sendDataOnlyPush } from "../services/fcm.service.js";
import { emitToUser, isUserOnline } from "../socket/emit.js";
import { buildPaginationMeta, getPagination } from "../utils/pagination.js";
import { UPLOAD_DIR, VISIBILITY } from "../constants.js";
import { ProfilePhoto } from "../models/profilePhoto.model.js";
import { Profile } from "../models/profile.model.js";
import { escapeRegex } from "../utils/search.js";
import fs from "fs";
import path from "path";

// Chat uploads are served as-is, so the stored extension decides the Content-Type: allowlist it
// (an .html or .svg "image" would run script on the API's origin). Mimetype isn't checked because
// mobile multipart often sends application/octet-stream.
const CHAT_IMAGE_EXTS = [".jpg", ".jpeg", ".png", ".webp", ".gif", ".heic"];
const CHAT_AUDIO_EXTS = [".m4a", ".aac", ".mp3", ".wav", ".ogg", ".oga", ".opus", ".webm", ".mp4", ".3gp", ".amr"];
const rejectUpload = (file, message) => {
  fs.unlink(file.path, () => {});
  throw new ApiError(400, message);
};

// Long enough to tell one thread from another in a list, short enough that a
// 5000-character message does not become a 5000-character row on the inbox.
const PREVIEW_LENGTH = 120;

export const previewOf = (message) => {
  if (message.messageType === "image") return "📷 Photo";
  if (message.messageType === "audio") return "🎤 Voice message";
  return String(message.text || "").slice(0, PREVIEW_LENGTH);
};

export const formatReplyTo = (replyMsg, userId) => {
  if (!replyMsg) return null;
  const isDeletedForCaller = replyMsg.deletedBy?.some(
    (one) => String(one) === String(userId)
  );
  const isDeletedForEveryone = Boolean(replyMsg.deletedForEveryone);
  return {
    _id: replyMsg._id,
    senderId: replyMsg.senderId,
    messageType: replyMsg.messageType || "text",
    text: isDeletedForCaller || isDeletedForEveryone
      ? ""
      : replyMsg.messageType === "image"
      ? ""
      : String(replyMsg.text || "").slice(0, 120),
    attachmentUrl: isDeletedForCaller || isDeletedForEveryone ? null : (replyMsg.attachmentUrl || null),
    deletedForMe: Boolean(isDeletedForCaller),
    deletedForEveryone: isDeletedForEveryone,
    durationSeconds: replyMsg.durationSeconds || null,
  };
};

/** The conversation, if this member is in it. Ownership lives in the filter. */
const ownedConversation = async (id, userId) => {
  if (!mongoose.isValidObjectId(id)) throw new ApiError(404, "Conversation not found");

  const conversation = await Conversation.findOne({
    _id: id,
    participants: userId,
  });

  if (!conversation) throw new ApiError(404, "Conversation not found");
  return conversation;
};

const otherParticipant = (conversation, userId) =>
  conversation.participants.find((one) => String(one) !== String(userId));

/**
 * GET /api/v1/conversations
 *
 * Sorted by lastMessageAt, which is on the conversation itself - see the note
 * on the schema. Without it this is one query plus one per row.
 */
const listConversations = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination(req.query);

  const filter = { participants: req.user._id };
  // Archiving is per person: the other side's inbox is untouched.
  filter.archivedBy = req.query.archived === "true"
    ? req.user._id
    : { $ne: req.user._id };

  // In-inbox partner search: ?q=<text>
  if (req.query.q) {
    const matchingPartnerIds = await User.find({
      fullName: { $regex: escapeRegex(req.query.q), $options: "i" },
    }).distinct("_id");
    filter.participants = { $all: [req.user._id], $in: matchingPartnerIds };
  }

  const [conversations, totalCount, activeSlotsCount, entitlements] = await Promise.all([
    Conversation.find(filter)
      .sort({ lastMessageAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate("participants", "fullName isVerified lastActiveAt gender")
      .lean(),
    Conversation.countDocuments(filter),
    Conversation.countDocuments({
      participants: req.user._id,
      archivedBy: { $ne: req.user._id },
    }),
    getEntitlements(req.user._id),
  ]);

  const rows = conversations.map((conversation) => ({
    ...conversation,
    partner: conversation.participants.find(
      (one) => String(one._id) !== String(req.user._id)
    ),
    unreadCount: conversation.unread?.[String(req.user._id)] || 0,
  }));

  const partnerUserIds = rows.map((r) => r.partner?._id).filter(Boolean);
  const matchIds = rows.map((r) => r.matchId).filter(Boolean);

  const [photos, profiles, blocks, matches, partnerUsers] = await Promise.all([
    ProfilePhoto.find({
      userId: { $in: partnerUserIds },
      isApproved: true,
      visibility: VISIBILITY.PUBLIC,
    })
      .select("userId url isPrimary")
      .lean(),
    Profile.find({ userId: { $in: partnerUserIds } })
      .select("userId images")
      .lean(),
    Block.find({
      $or: [
        { blockerId: req.user._id, blockedUserId: { $in: partnerUserIds } },
        { blockerId: { $in: partnerUserIds }, blockedUserId: req.user._id },
      ],
    }).lean(),
    Match.find({ _id: { $in: matchIds } }).select("status").lean(),
    User.find({ _id: { $in: partnerUserIds } }).select("settings").lean(),
  ]);

  const photoMap = new Map();
  for (const p of photos) {
    if (p.isPrimary || !photoMap.has(String(p.userId))) {
      photoMap.set(String(p.userId), p.url);
    }
  }
  const profileMap = new Map(profiles.map((p) => [String(p.userId), p]));
  const blockMap = new Map();
  for (const b of blocks) {
    if (String(b.blockerId) === String(req.user._id)) {
      blockMap.set(String(b.blockedUserId), "me");
    } else {
      blockMap.set(String(b.blockerId), "them");
    }
  }
  const matchStatusMap = new Map(matches.map((m) => [String(m._id), m.status]));
  const settingsMap = new Map(partnerUsers.map((u) => [String(u._id), u.settings || {}]));

  const now = new Date();
  const enrichedRows = rows.map((row) => {
    if (!row.partner) return row;
    const uid = String(row.partner._id);
    const photoUrl =
      photoMap.get(uid) || profileMap.get(uid)?.images?.[0] || null;
    const muteRecord = row.mutedBy?.find(
      (m) =>
        String(m.userId) === String(req.user._id) &&
        (!m.until || new Date(m.until) > now)
    );
    const isMuted = Boolean(muteRecord);
    const mutedUntil = muteRecord?.until || null;

    const blockedBy = blockMap.get(uid) || null;
    const matchStatus = row.matchId ? matchStatusMap.get(String(row.matchId)) : null;
    const isMatchEnded = Boolean(matchStatus && matchStatus !== "active");
    const canMessage = !blockedBy && !isMatchEnded;

    const partnerSettings = settingsMap.get(uid) || {};
    const hidePresence = blockedBy === "them" || partnerSettings.showOnlineStatus === false;

    return {
      ...row,
      isMuted,
      mutedUntil,
      until: mutedUntil,
      isArchived:
        row.archivedBy?.some((u) => String(u) === String(req.user._id)) ||
        false,
      canMessage,
      blockedBy,
      lastMessageType: row.lastMessageType || (row.lastMessagePreview?.startsWith("📷") ? "image" : row.lastMessagePreview?.startsWith("🎤") ? "audio" : "text"),
      lastMessageSender: row.lastMessageSender ? String(row.lastMessageSender) : null,
      partner: {
        ...row.partner,
        photoUrl,
        isOnline: hidePresence ? false : isUserOnline(row.partner._id),
        lastActiveAt: hidePresence ? null : (row.partner.lastActiveAt || null),
      },
    };
  });

  const slotLimit = entitlements.isSubscribed ? 10 : 5;

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        {
          conversations: enrichedRows,
          chatSlots: { limit: slotLimit, used: activeSlotsCount },
          pagination: buildPaginationMeta({ page, limit, totalCount }),
        },
        "Your conversations"
      )
    );
});

/**
 * POST /api/v1/conversations/:userId - open a thread with somebody.
 *
 * A match already has one, made with the match itself. Any member may message
 * any other without matching first (product decision); blocks and the active
 * chat-slot limit still apply.
 */
const openConversation = asyncHandler(async (req, res) => {
  const targetId = req.params.userId;

  if (String(targetId) === String(req.user._id)) {
    throw new ApiError(400, "That is you");
  }

  const blockedBy = await getBlockStatusBetween(req.user._id, targetId);
  if (blockedBy) {
    throw new ApiError(404, "Member not found");
  }

  // 1. Check if conversation already exists between the two participants
  const existing = await Conversation.findOne({
    participants: { $all: [req.user._id, targetId], $size: 2 },
  });

  if (existing) {
    const blockedBy = await getBlockStatusBetween(req.user._id, targetId);
    let isMatchEnded = false;
    if (existing.matchId) {
      const match = await Match.findById(existing.matchId).select("status").lean();
      if (match && match.status !== "active") isMatchEnded = true;
    }
    const canMessage = !blockedBy && !isMatchEnded;

    return res.status(200).json(new ApiResponse(200, {
      ...existing.toObject(),
      canMessage,
      blockedBy,
      lastMessageType: existing.lastMessageType || "text",
    }, "Conversation"));
  }

  // 2. Check if active match exists
  const match = await Match.findOne({
    users: { $all: [req.user._id, targetId] },
    status: "active",
  });

  if (match?.conversationId) {
    const existingMatchConvo = await Conversation.findById(match.conversationId);
    if (existingMatchConvo) {
      return res.status(200).json(new ApiResponse(200, {
        ...existingMatchConvo.toObject(),
        canMessage: true,
        blockedBy: null,
        lastMessageType: existingMatchConvo.lastMessageType || "text",
      }, "Conversation"));
    }
  }

  // Active chat slots limit check for new conversation (5 for free, 10 for Gold)
  const entitlements = await getEntitlements(req.user._id);
  const activeCount = await Conversation.countDocuments({
    participants: req.user._id,
    archivedBy: { $ne: req.user._id },
  });
  const slotLimit = entitlements.isSubscribed ? 10 : 5;
  if (activeCount >= slotLimit) {
    throw new ApiError(
      409,
      `You can have ${slotLimit} active chats. Archive one to start another.`,
      [],
      "CHAT_LIMIT"
    );
  }

  const conversation = await Conversation.create({
    participants: [req.user._id, targetId],
    matchId: match?._id,
  });

  return res.status(201).json(new ApiResponse(201, {
    ...conversation.toObject(),
    canMessage: true,
    blockedBy: null,
    lastMessageType: "text",
  }, "Conversation opened"));
});

/**
 * GET /api/v1/conversations/:id
 * Fetch single conversation details, partner profile, photo, and unread counts.
 * Accepts conversation ID or partner user ID without 404.
 */
const getConversationById = asyncHandler(async (req, res) => {
  let conversation = null;
  if (mongoose.isValidObjectId(req.params.id)) {
    conversation = await Conversation.findOne({
      _id: req.params.id,
      participants: req.user._id,
    });
    if (!conversation) {
      // Allow passing partner userId as well
      conversation = await Conversation.findOne({
        participants: { $all: [req.user._id, req.params.id], $size: 2 },
      });
    }
  }

  if (!conversation) throw new ApiError(404, "Conversation not found");

  const populated = await Conversation.findById(conversation._id)
    .populate("participants", "fullName isVerified lastActiveAt gender")
    .lean();

  const partner = populated.participants.find(
    (one) => String(one._id) !== String(req.user._id)
  );

  let photoUrl = null;
  let blockedBy = null;
  let isMatchEnded = false;
  let partnerSettings = {};

  if (partner?._id) {
    const [photo, profile, blockStatus, matchDoc, partnerUser] = await Promise.all([
      ProfilePhoto.findOne({
        userId: partner._id,
        isApproved: true,
        visibility: VISIBILITY.PUBLIC,
      })
        .sort({ isPrimary: -1 })
        .select("url")
        .lean(),
      Profile.findOne({ userId: partner._id }).select("images").lean(),
      getBlockStatusBetween(req.user._id, partner._id),
      conversation.matchId ? Match.findById(conversation.matchId).select("status").lean() : null,
      User.findById(partner._id).select("settings").lean(),
    ]);
    photoUrl = photo?.url || profile?.images?.[0] || null;
    blockedBy = blockStatus;
    isMatchEnded = Boolean(matchDoc && matchDoc.status !== "active");
    partnerSettings = partnerUser?.settings || {};
  }

  const now = new Date();
  const muteRecord = conversation.mutedBy?.find(
    (m) =>
      String(m.userId) === String(req.user._id) &&
      (!m.until || new Date(m.until) > now)
  );
  const isMuted = Boolean(muteRecord);
  const mutedUntil = muteRecord?.until || null;

  const canMessage = !blockedBy && !isMatchEnded;
  const hidePresence = blockedBy === "them" || partnerSettings.showOnlineStatus === false;

  const enriched = {
    ...populated,
    canMessage,
    blockedBy,
    lastMessageType: populated.lastMessageType || (populated.lastMessagePreview?.startsWith("📷") ? "image" : populated.lastMessagePreview?.startsWith("🎤") ? "audio" : "text"),
    lastMessageSender: populated.lastMessageSender ? String(populated.lastMessageSender) : null,
    partner: partner
      ? {
          ...partner,
          photoUrl,
          isOnline: hidePresence ? false : isUserOnline(partner._id),
          lastActiveAt: hidePresence ? null : (partner.lastActiveAt || null),
        }
      : null,
    unreadCount: populated.unread?.[String(req.user._id)] || 0,
    isArchived:
      conversation.archivedBy?.some((u) => String(u) === String(req.user._id)) ||
      false,
    isMuted,
    mutedUntil,
    until: mutedUntil,
  };

  return res
    .status(200)
    .json(new ApiResponse(200, enriched, "Conversation details"));
});

/**
 * GET /api/v1/conversations/:id/messages or GET /api/v1/messages?conversationId=:id
 *
 * Cursor paging on _id, not skip/limit. A long thread makes `skip: 5000` walk
 * five thousand documents on every scroll; `_id < cursor` on the existing index
 * is a seek. Newest first, because that is the screen the client opens on.
 */
const listMessages = asyncHandler(async (req, res) => {
  const conversationId = req.params.id || req.query.conversationId;
  if (!conversationId) {
    throw new ApiError(400, "Conversation ID is required");
  }

  const conversation = await ownedConversation(conversationId, req.user._id);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 30));

  // Exclude deleted-for-me rows completely from list
  const filter = {
    conversationId: conversation._id,
    deletedBy: { $ne: req.user._id },
  };

  if (req.query.before && mongoose.isValidObjectId(req.query.before)) {
    filter._id = { $lt: new mongoose.Types.ObjectId(String(req.query.before)) };
  }

  // In-thread message search: ?q=<text>
  if (req.query.q) {
    filter.text = { $regex: escapeRegex(req.query.q), $options: "i" };
  }

  const messages = await Message.find(filter)
    .sort({ _id: -1 })
    .limit(limit + 1)
    .lean();

  const hasMore = messages.length > limit;
  if (hasMore) messages.pop();

  const replyIds = messages.map((m) => m.replyToId).filter(Boolean);
  const replyMap = new Map();
  if (replyIds.length > 0) {
    const replyMsgs = await Message.find({ _id: { $in: replyIds } }).lean();
    for (const rm of replyMsgs) {
      replyMap.set(String(rm._id), rm);
    }
  }

  const cleaned = messages.map((message) => {
    const isDeletedForEveryone = Boolean(message.deletedForEveryone);
    const targetReply = message.replyToId
      ? replyMap.get(String(message.replyToId))
      : null;
    const isDelivered = Boolean(message.isDelivered);
    const isSeen = Boolean(message.isSeen || message.isRead);
    const status = isSeen ? "seen" : isDelivered ? "delivered" : "sent";

    return {
      ...message,
      text: isDeletedForEveryone ? "" : message.text,
      attachmentUrl: isDeletedForEveryone ? null : message.attachmentUrl,
      deletedForMe: false,
      deletedForEveryone: isDeletedForEveryone,
      durationSeconds: message.durationSeconds || null,
      status,
      isDelivered,
      deliveredAt: message.deliveredAt || null,
      isRead: isSeen,
      readAt: message.readAt || message.seenAt || null,
      isSeen,
      seenAt: message.seenAt || message.readAt || null,
      replyToId: message.replyToId || null,
      replyTo: targetReply ? formatReplyTo(targetReply, req.user._id) : null,
    };
  });

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        messages: cleaned,
        hasMore,
        nextCursor: hasMore ? messages[messages.length - 1]?._id : null,
      },
      "Messages"
    )
  );
});

/**
 * GET /api/v1/messages/:id
 * Retrieve a single message with delivery, seen status, and populated replyTo.
 */
const getMessageById = asyncHandler(async (req, res) => {
  const message = await Message.findById(req.params.id).lean();
  if (!message) throw new ApiError(404, "Message not found");

  const isSender = String(message.senderId) === String(req.user._id);
  const isReceiver = String(message.receiverId) === String(req.user._id);

  if (!isSender && !isReceiver) {
    throw new ApiError(403, "Access denied");
  }

  const isDeletedForMe = message.deletedBy?.some(
    (one) => String(one) === String(req.user._id)
  );
  const isDeletedForEveryone = Boolean(message.deletedForEveryone);

  let replyTo = null;
  if (message.replyToId) {
    const targetReply = await Message.findById(message.replyToId).lean();
    replyTo = targetReply ? formatReplyTo(targetReply, req.user._id) : null;
  }

  const isDelivered = Boolean(message.isDelivered);
  const isSeen = Boolean(message.isSeen || message.isRead);
  const status = isSeen ? "seen" : isDelivered ? "delivered" : "sent";

  const formatted = {
    ...message,
    text: isDeletedForMe || isDeletedForEveryone ? "" : message.text,
    attachmentUrl: isDeletedForMe || isDeletedForEveryone ? null : message.attachmentUrl,
    deletedForMe: Boolean(isDeletedForMe),
    deletedForEveryone: isDeletedForEveryone,
    durationSeconds: message.durationSeconds || null,
    status,
    isDelivered,
    deliveredAt: message.deliveredAt || null,
    isRead: isSeen,
    readAt: message.readAt || message.seenAt || null,
    isSeen,
    seenAt: message.seenAt || message.readAt || null,
    replyToId: message.replyToId || null,
    replyTo,
  };

  return res.status(200).json(new ApiResponse(200, formatted, "Message details"));
});

/**
 * POST /api/v1/conversations/:id/messages or POST /api/v1/messages
 */
const sendMessage = asyncHandler(async (req, res) => {
  const conversationId = req.params.id || req.body?.conversationId;
  if (!conversationId) {
    throw new ApiError(400, "Conversation ID is required");
  }

  const conversation = await ownedConversation(conversationId, req.user._id);
  const receiverId = otherParticipant(conversation, req.user._id);

  if (await isBlockedBetween(req.user._id, receiverId)) {
    throw new ApiError(403, "You cannot message this member");
  }

  if (conversation.matchId) {
    const match = await Match.findById(conversation.matchId).select("status").lean();
    if (match && match.status !== "active") {
      throw new ApiError(403, "This match has ended");
    }
  }

  const text = req.body?.text || req.body?.message || req.body?.content;

  // Determine messageType: text, image, or audio
  let messageType = "text";
  let durationSeconds = null;

  if (req.file) {
    const isAudio =
      req.file.fieldname === "audio" ||
      req.file.mimetype?.startsWith("audio") ||
      req.body?.messageType === "audio";

    if (isAudio) {
      messageType = "audio";
      if (!CHAT_AUDIO_EXTS.includes(path.extname(req.file.originalname || "").toLowerCase())) {
        rejectUpload(req.file, "Unsupported audio format");
      }
      // Validate audio file size max 2MB
      if (req.file.size > 2 * 1024 * 1024) {
        throw new ApiError(400, "Audio file must be 2MB or smaller");
      }
      durationSeconds = Math.min(120, Math.max(1, parseInt(req.body?.durationSeconds, 10) || 1));
    } else {
      messageType = "image";
      if (!CHAT_IMAGE_EXTS.includes(path.extname(req.file.originalname || "").toLowerCase()) || req.file.size > 10 * 1024 * 1024) {
        rejectUpload(req.file, "Send a JPG, PNG, WebP or GIF image up to 10MB");
      }
    }
  } else if (req.body?.messageType === "audio") {
    messageType = "audio";
    durationSeconds = Math.min(120, Math.max(1, parseInt(req.body?.durationSeconds, 10) || 1));
  }

  if (!req.file && (!text || !String(text).trim()) && messageType !== "audio") {
    throw new ApiError(400, "Message text cannot be empty");
  }

  // Validate replyToId if provided
  const replyToId = req.body?.replyToId;
  let targetReplyMsg = null;
  if (replyToId) {
    if (!mongoose.isValidObjectId(replyToId)) {
      throw new ApiError(400, "Invalid reply target");
    }
    targetReplyMsg = await Message.findById(replyToId).lean();
    if (
      !targetReplyMsg ||
      String(targetReplyMsg.conversationId) !== String(conversation._id)
    ) {
      throw new ApiError(400, "Invalid reply target");
    }
  }

  const receiverOnline = isUserOnline(receiverId);
  const now = new Date();

  const message = await Message.create({
    conversationId: conversation._id,
    senderId: req.user._id,
    receiverId,
    messageType,
    text: text ? String(text).trim() : undefined,
    attachmentUrl: req.file
      ? `/${UPLOAD_DIR.replace(/^\/+/, "")}/${req.file.filename}`
      : undefined,
    attachmentStorageKey: req.file?.filename,
    durationSeconds,
    isDelivered: Boolean(receiverOnline),
    deliveredAt: receiverOnline ? now : undefined,
    isRead: false,
    isSeen: false,
    replyToId: targetReplyMsg?._id || undefined,
  });

  await Conversation.updateOne(
    { _id: conversation._id },
    {
      $set: {
        lastMessageAt: message.createdAt,
        lastMessagePreview: previewOf(message),
        lastMessageSender: req.user._id,
        lastMessageType: messageType,
      },
      $inc: { [`unread.${receiverId}`]: 1 },
      // A new message pulls the thread back out of the receiver's archive
      $pull: { archivedBy: receiverId },
    }
  );

  const payload = {
    ...message.toObject(),
    status: receiverOnline ? "delivered" : "sent",
    deletedForEveryone: false,
    deletedForMe: false,
    durationSeconds,
    isSeen: message.isRead,
    seenAt: message.readAt,
    replyToId: message.replyToId || null,
    replyTo: targetReplyMsg ? formatReplyTo(targetReplyMsg, req.user._id) : null,
  };

  // 1. Deliver message:new ONLY to the receiver
  emitToUser(receiverId, "message:new", payload);

  // 2. Cross-device sync: notify other active devices of sender with message:sent
  emitToUser(req.user._id, "message:sent", payload);

  if (receiverOnline) {
    emitToUser(req.user._id, "message:delivered", {
      conversationId: conversation._id,
      messageIds: [String(message._id)],
      messageId: message._id,
      by: receiverId,
      deliveredTo: receiverId,
      at: now.toISOString(),
      deliveredAt: now,
    });
  }

  // 3. Push notification check
  const isMutedByReceiver = conversation.mutedBy?.some(
    (m) =>
      String(m.userId) === String(receiverId) &&
      (!m.until || new Date(m.until) > now)
  );

  const receiverUser = await User.findById(receiverId).select("settings").lean();
  const receiverSettings = receiverUser?.settings || {};

  if (!isMutedByReceiver && receiverSettings.messageNotifications !== false) {
    let pushBody = previewOf(message);
    if (receiverSettings.messagePreview === false) {
      pushBody = messageType === "image" ? "Photo" : messageType === "audio" ? "Voice message" : "New message";
    }

    await notify({
      userId: receiverId,
      type: "message_received",
      title: req.user.fullName,
      body: pushBody,
      data: { conversationId: conversation._id, messageId: message._id, senderId: req.user._id },
    });
  }

  return res.status(201).json(new ApiResponse(201, payload, "Sent"));
});

/**
 * PATCH /api/v1/conversations/:id/read or /seen
 * Mark all messages in conversation as read and seen.
 */
const markRead = asyncHandler(async (req, res) => {
  const conversation = await ownedConversation(req.params.id, req.user._id);
  const now = new Date();

  const unreadMessages = await Message.find({
    conversationId: conversation._id,
    receiverId: req.user._id,
    isRead: false,
  }).select("_id senderId");

  const messageIds = unreadMessages.map((m) => String(m._id));

  await Message.updateMany(
    { conversationId: conversation._id, receiverId: req.user._id, isRead: false },
    {
      $set: {
        isRead: true,
        readAt: now,
        isSeen: true,
        seenAt: now,
        isDelivered: true,
        deliveredAt: now,
      },
    }
  );

  await Conversation.updateOne(
    { _id: conversation._id },
    { $set: { [`unread.${req.user._id}`]: 0 } }
  );

  const otherId = otherParticipant(conversation, req.user._id);
  if (otherId && messageIds.length > 0) {
    const receiptPayload = {
      conversationId: conversation._id,
      messageIds,
      messageId: messageIds[messageIds.length - 1] || null,
      by: req.user._id,
      readBy: req.user._id,
      seenBy: req.user._id,
      at: now.toISOString(),
      readAt: now,
      seenAt: now,
    };
    emitToUser(otherId, "message:read", receiptPayload);
    emitToUser(otherId, "message:seen", receiptPayload);
  }

  // Silent push to sync notification dismissal on user's devices (C6)
  sendDataOnlyPush({
    userIds: [req.user._id],
    data: {
      type: "conversation_read",
      conversationId: String(conversation._id),
    },
  }).catch(() => {});

  return res.status(200).json(
    new ApiResponse(
      200,
      { marked: messageIds.length, messageIds, readAt: now, seenAt: now },
      "Marked as read/seen"
    )
  );
});

/**
 * PATCH /api/v1/conversations/:id/delivered
 * Mark all received messages in conversation as delivered.
 */
const markDelivered = asyncHandler(async (req, res) => {
  const conversation = await ownedConversation(req.params.id, req.user._id);
  const now = new Date();

  const undelivered = await Message.find({
    conversationId: conversation._id,
    receiverId: req.user._id,
    isDelivered: false,
  }).select("_id senderId");

  const messageIds = undelivered.map((m) => String(m._id));

  await Message.updateMany(
    {
      conversationId: conversation._id,
      receiverId: req.user._id,
      isDelivered: false,
    },
    { $set: { isDelivered: true, deliveredAt: now } }
  );

  const otherId = otherParticipant(conversation, req.user._id);
  if (otherId && messageIds.length > 0) {
    const receiptPayload = {
      conversationId: conversation._id,
      messageIds,
      messageId: messageIds[messageIds.length - 1] || null,
      by: req.user._id,
      deliveredTo: req.user._id,
      at: now.toISOString(),
      deliveredAt: now,
    };
    emitToUser(otherId, "message:delivered", receiptPayload);
  }

  return res.status(200).json(
    new ApiResponse(
      200,
      { marked: messageIds.length, messageIds, deliveredAt: now },
      "Marked as delivered"
    )
  );
});

/**
 * PATCH /api/v1/messages/:id/read or /seen
 * Mark single message as read and seen.
 */
const markMessageRead = asyncHandler(async (req, res) => {
  const message = await Message.findById(req.params.id);
  if (!message || String(message.receiverId) !== String(req.user._id)) {
    throw new ApiError(404, "Message not found or not addressed to you");
  }

  const now = new Date();
  if (!message.isRead || !message.isSeen) {
    message.isRead = true;
    message.readAt = now;
    message.isSeen = true;
    message.seenAt = now;
    message.isDelivered = true;
    if (!message.deliveredAt) message.deliveredAt = now;
    await message.save();

    await Conversation.updateOne(
      { _id: message.conversationId, [`unread.${req.user._id}`]: { $gt: 0 } },
      { $inc: { [`unread.${req.user._id}`]: -1 } }
    );

    const receiptPayload = {
      conversationId: message.conversationId,
      messageIds: [String(message._id)],
      messageId: message._id,
      by: req.user._id,
      readBy: req.user._id,
      seenBy: req.user._id,
      at: now.toISOString(),
      readAt: now,
      seenAt: now,
    };
    emitToUser(message.senderId, "message:read", receiptPayload);
    emitToUser(message.senderId, "message:seen", receiptPayload);
  }

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        messageId: message._id,
        isRead: message.isRead,
        isSeen: message.isSeen,
        readAt: message.readAt,
        seenAt: message.seenAt,
      },
      "Message marked as read/seen"
    )
  );
});

/**
 * PATCH /api/v1/messages/:id/delivered
 * Mark single message as delivered.
 */
const markMessageDelivered = asyncHandler(async (req, res) => {
  const message = await Message.findById(req.params.id);
  if (!message || String(message.receiverId) !== String(req.user._id)) {
    throw new ApiError(404, "Message not found or not addressed to you");
  }

  const now = new Date();
  if (!message.isDelivered) {
    message.isDelivered = true;
    message.deliveredAt = now;
    await message.save();

    const receiptPayload = {
      conversationId: message.conversationId,
      messageIds: [String(message._id)],
      messageId: message._id,
      by: req.user._id,
      deliveredTo: req.user._id,
      at: now.toISOString(),
      deliveredAt: now,
    };
    emitToUser(message.senderId, "message:delivered", receiptPayload);
  }

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        messageId: message._id,
        isDelivered: message.isDelivered,
        deliveredAt: message.deliveredAt,
      },
      "Message marked as delivered"
    )
  );
});

/** PATCH /api/v1/conversations/:id/mute - Mute conversation */
const muteConversation = asyncHandler(async (req, res) => {
  const conversation = await ownedConversation(req.params.id, req.user._id);
  const muted = req.body?.muted !== false;
  let until = req.body?.until ? new Date(req.body.until) : null;
  const durationHours = req.body?.durationHours !== undefined ? req.body.durationHours : req.body?.hours;

  if (muted && !until && durationHours !== undefined && Number(durationHours) > 0) {
    until = new Date(Date.now() + Number(durationHours) * 3600 * 1000);
  }

  await Conversation.updateOne(
    { _id: conversation._id },
    { $pull: { mutedBy: { userId: req.user._id } } }
  );

  if (muted) {
    await Conversation.updateOne(
      { _id: conversation._id },
      { $addToSet: { mutedBy: { userId: req.user._id, until } } }
    );
  }

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        isMuted: muted,
        until,
        durationHours: durationHours !== undefined ? Number(durationHours) : null,
      },
      muted ? "Conversation muted" : "Conversation unmuted"
    )
  );
});

/** DELETE /api/v1/conversations/:id/messages - Clear chat for caller */
const clearChat = asyncHandler(async (req, res) => {
  const conversation = await ownedConversation(req.params.id, req.user._id);

  const result = await Message.updateMany(
    { conversationId: conversation._id },
    { $addToSet: { deletedBy: req.user._id } }
  );

  return res.status(200).json(
    new ApiResponse(200, { cleared: result.modifiedCount }, "Chat cleared")
  );
});

/** PATCH /api/v1/conversations/:id/archive - this member's inbox only. */
const setArchived = asyncHandler(async (req, res) => {
  const conversation = await ownedConversation(req.params.id, req.user._id);
  const archived = req.body?.archived !== false;

  await Conversation.updateOne(
    { _id: conversation._id },
    archived
      ? { $addToSet: { archivedBy: req.user._id } }
      : { $pull: { archivedBy: req.user._id } }
  );

  return res
    .status(200)
    .json(new ApiResponse(200, null, archived ? "Archived" : "Restored"));
});

/** DELETE /api/v1/messages/:id - for me, or ?scope=everyone */
const deleteMessage = asyncHandler(async (req, res) => {
  const message = await Message.findById(req.params.id);

  if (
    !message ||
    ![message.senderId, message.receiverId].some(
      (one) => String(one) === String(req.user._id)
    )
  ) {
    throw new ApiError(404, "Message not found");
  }

  const scope = req.query.scope || req.body?.scope;
  if (scope === "everyone") {
    // 1. Sender only
    if (String(message.senderId) !== String(req.user._id)) {
      throw new ApiError(403, "Only the sender can delete for everyone");
    }

    // 2. 1-hour window check
    const ONE_HOUR_MS = 60 * 60 * 1000;
    const ageMs = Date.now() - new Date(message.createdAt).getTime();
    if (ageMs > ONE_HOUR_MS) {
      throw new ApiError(403, "Too late to delete for everyone", [], "DELETE_WINDOW_EXPIRED");
    }

    // 3. Mark deletedForEveryone and blank contents
    message.deletedForEveryone = true;
    message.text = "";
    message.attachmentUrl = null;
    message.attachmentStorageKey = null;
    await message.save();

    // 4. Update Conversation preview if this was the last message
    const conversation = await Conversation.findById(message.conversationId);
    if (conversation) {
      const lastMsg = await Message.findOne({
        conversationId: conversation._id,
        deletedForEveryone: { $ne: true },
      }).sort({ createdAt: -1 });

      if (lastMsg) {
        conversation.lastMessagePreview = previewOf(lastMsg);
        conversation.lastMessageSender = lastMsg.senderId;
        conversation.lastMessageAt = lastMsg.createdAt;
        conversation.lastMessageType = lastMsg.messageType || "text";
      } else {
        conversation.lastMessagePreview = "";
      }
      await conversation.save();
    }

    // 5. Emit socket event message:deleted to BOTH participants
    emitToUser(message.senderId, "message:deleted", {
      conversationId: message.conversationId,
      messageId: message._id,
    });
    emitToUser(message.receiverId, "message:deleted", {
      conversationId: message.conversationId,
      messageId: message._id,
    });

    // Silent push to dismiss notification on recipient's device (C6)
    sendDataOnlyPush({
      userIds: [message.receiverId],
      data: {
        type: "message_deleted",
        conversationId: String(message.conversationId),
        messageId: String(message._id),
      },
    }).catch(() => {});

    return res.status(200).json(
      new ApiResponse(200, { deletedForEveryone: true, messageId: message._id }, "Deleted for everyone")
    );
  }

  // Delete for me
  await Message.updateOne(
    { _id: message._id },
    { $addToSet: { deletedBy: req.user._id } }
  );

  return res.status(200).json(new ApiResponse(200, null, "Removed from your view"));
});

/** GET /api/v1/messages/unread-count - the badge. */
const getUnreadCount = asyncHandler(async (req, res) => {
  const count = await Message.countDocuments({
    receiverId: req.user._id,
    isRead: false,
  });

  return res.status(200).json(new ApiResponse(200, { count }, "Unread messages"));
});

/** GET /api/v1/me/settings or /users/settings */
const getMySettings = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id).select("settings").lean();
  const defaultSettings = {
    messageNotifications: true,
    messagePreview: true,
    matchNotifications: true,
    likeNotifications: true,
    activityNotifications: true,
    readReceipts: true,
    showOnlineStatus: true,
    allowMessagesFrom: "matches",
    profileVisibility: "visible",
    blockSocialChatRequests: false,
    blockPhoneContacts: false,
    blockedContacts: [],
    language: "en",
    goldBadgeVisible: true,
  };
  const settings = {
    ...defaultSettings,
    ...(user?.settings || {}),
    profileShareLink: `https://findanikah.app/profiles/${req.user._id}`,
  };
  return res.status(200).json(new ApiResponse(200, settings, "Settings retrieved"));
});

/** PATCH /api/v1/me/settings or /users/settings */
const updateMySettings = asyncHandler(async (req, res) => {
  const allowed = [
    "messageNotifications",
    "messagePreview",
    "matchNotifications",
    "likeNotifications",
    "activityNotifications",
    "readReceipts",
    "showOnlineStatus",
    "allowMessagesFrom",
    "profileVisibility",
    "blockSocialChatRequests",
    "blockPhoneContacts",
    "language",
    "goldBadgeVisible",
  ];
  const updates = {};
  for (const key of allowed) {
    if (req.body[key] !== undefined) {
      updates[`settings.${key}`] = req.body[key];
    }
  }

  if (req.body.profileVisibility !== undefined) {
    const isHidden = req.body.profileVisibility === "hidden";
    await Profile.findOneAndUpdate(
      { userId: req.user._id },
      { $set: { isPaused: isHidden, isDiscoverable: !isHidden } }
    );
  }

  const updatedUser = await User.findByIdAndUpdate(
    req.user._id,
    { $set: updates },
    { new: true, runValidators: true }
  ).select("settings");

  const defaultSettings = {
    messageNotifications: true,
    messagePreview: true,
    readReceipts: true,
    showOnlineStatus: true,
    allowMessagesFrom: "matches",
    profileVisibility: "visible",
    blockSocialChatRequests: false,
    blockPhoneContacts: false,
    blockedContacts: [],
    language: "en",
    goldBadgeVisible: true,
  };
  const userSettingsObj = updatedUser?.settings ? (updatedUser.settings.toObject ? updatedUser.settings.toObject() : updatedUser.settings) : {};
  const finalSettings = {
    ...defaultSettings,
    ...userSettingsObj,
    profileShareLink: `https://findanikah.app/profiles/${req.user._id}`,
  };

  return res.status(200).json(new ApiResponse(200, finalSettings, "Settings updated"));
});

/** POST /api/v1/me/blocked-contacts */
const uploadBlockedContacts = asyncHandler(async (req, res) => {
  const rawList = Array.isArray(req.body?.contacts)
    ? req.body.contacts
    : Array.isArray(req.body)
      ? req.body
      : [];

  const formatted = rawList
    .map((item) => {
      const phone = typeof item === "string" ? item.trim() : item?.phone ? String(item.phone).trim() : null;
      if (!phone) return null;
      const cleanPhone = phone.replace(/[^\d+]/g, "");
      return {
        phone: cleanPhone,
        name: typeof item === "object" && item.name ? String(item.name).trim() : "Contact",
        addedAt: new Date(),
      };
    })
    .filter(Boolean);

  const updatedUser = await User.findByIdAndUpdate(
    req.user._id,
    {
      $addToSet: { "settings.blockedContacts": { $each: formatted } },
      $set: { "settings.blockPhoneContacts": true },
    },
    { new: true }
  ).select("settings");

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        blockedCount: updatedUser?.settings?.blockedContacts?.length || 0,
        blockedContacts: updatedUser?.settings?.blockedContacts || [],
      },
      "Blocked contacts uploaded successfully"
    )
  );
});

/** POST /api/v1/me/pause - "Take a break" */
const pauseProfile = asyncHandler(async (req, res) => {
  const isPaused = req.body?.isPaused !== false;
  const days = Number(req.body?.durationDays || req.body?.pauseDurationDays) || null;
  const pausedUntil = days ? new Date(Date.now() + days * 24 * 60 * 60 * 1000) : null;

  await Promise.all([
    Profile.findOneAndUpdate(
      { userId: req.user._id },
      {
        $set: {
          isPaused,
          isDiscoverable: !isPaused,
          pausedUntil,
        },
      }
    ),
    User.findByIdAndUpdate(req.user._id, {
      $set: {
        "settings.profileVisibility": isPaused ? "hidden" : "visible",
      },
    }),
  ]);

  return res.status(200).json(
    new ApiResponse(
      200,
      { isPaused, pausedUntil },
      isPaused ? "Profile paused. You are taking a break." : "Profile resumed. You are discoverable again."
    )
  );
});

/** POST /api/v1/me/reset-deck - "Start again" */
const resetDeck = asyncHandler(async (req, res) => {
  const { Pass } = await import("../models/pass.model.js");
  const result = await Pass.deleteMany({ passerId: req.user._id });

  return res.status(200).json(
    new ApiResponse(
      200,
      { passesCleared: result.deletedCount },
      "Deck reset. You can now see previously passed profiles again."
    )
  );
});

export {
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
};
