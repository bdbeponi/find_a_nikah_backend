import { Server } from "socket.io";
import mongoose from "mongoose";
import { User } from "../models/user.model.js";
import { Conversation } from "../models/conversation.model.js";
import { Message } from "../models/message.model.js";
import { Like } from "../models/like.model.js";
import { Match } from "../models/match.model.js";
import { SupportTicket } from "../models/supportTicket.model.js";
import { verifyAccessToken } from "../utils/jwt.js";
import { ACCOUNT_STATUS } from "../constants.js";
import { setIo, emitToUser, emitToRoom, isUserOnline } from "./emit.js";
import { isBlockedBetween, getBlockedUserIds } from "../services/block.service.js";
import { getEntitlements } from "../services/entitlement.service.js";
import { notify } from "../services/notification.service.js";
import { announceMatch, ensureMatch } from "../services/match.service.js";
import { previewOf, formatReplyTo } from "../controllers/chat.controllers.js";

const readToken = (socket) =>
  socket.handshake.auth?.token ||
  socket.handshake.headers?.authorization?.replace("Bearer ", "");

/**
 * Attaches a realtime layer to the HTTP server.
 *
 * Realtime messaging between user profiles:
 * - Direct messaging & conversation management
 * - Realtime compliments from profile to profile
 * - Read receipts & typing indicators
 *
 * Realtime customer support ticket system:
 * - Ticket creation & streaming replies
 * - Ticket status updates & staff broadcasting
 */
export const initSocket = (httpServer) => {
  const io = new Server(httpServer, {
    cors: {
      origin: (process.env.CORS_ORIGIN || "http://localhost:3002")
        .split(",")
        .map((origin) => origin.trim())
        .filter(Boolean),
      credentials: true,
    },
  });

  io.use(async (socket, next) => {
    try {
      const token = readToken(socket);
      if (!token) {
        const err = new Error("Unauthorized");
        err.data = { code: "UNAUTHORIZED", message: "Missing token" };
        return next(err);
      }

      let decoded;
      try {
        decoded = verifyAccessToken(token);
      } catch (jwtErr) {
        if (
          jwtErr.name === "TokenExpiredError" ||
          jwtErr.message?.toLowerCase().includes("expired")
        ) {
          const err = new Error("Token expired");
          err.data = { code: "TOKEN_EXPIRED", message: "Token expired" };
          return next(err);
        }
        const err = new Error("Unauthorized");
        err.data = { code: "UNAUTHORIZED", message: "Invalid token" };
        return next(err);
      }

      const user = await User.findById(decoded._id).select(
        "_id fullName role accountStatus gender settings"
      );

      if (!user || user.accountStatus !== ACCOUNT_STATUS.ACTIVE) {
        const err = new Error("Unauthorized");
        err.data = { code: "UNAUTHORIZED", message: "Account inactive" };
        return next(err);
      }

      socket.userId = String(user._id);
      socket.userRole = user.role || "user";
      socket.userFullName = user.fullName || "Member";
      socket.userGender = user.gender || "male";
      socket.userSettings = user.settings || {};
      next();
    } catch {
      const err = new Error("Unauthorized");
      err.data = { code: "UNAUTHORIZED", message: "Authentication failed" };
      next(err);
    }
  });

  const broadcastPresence = async (userId, online) => {
    try {
      const now = new Date();
      const currentUser = await User.findById(userId).select("settings").lean();
      if (currentUser?.settings?.showOnlineStatus === false && online) {
        return; // Member chose to hide presence
      }

      const convos = await Conversation.find({ participants: userId })
        .select("participants")
        .lean();
      const partnerIds = new Set();
      for (const c of convos) {
        for (const p of c.participants) {
          if (String(p) !== String(userId)) partnerIds.add(String(p));
        }
      }

      // Filter out blocked users (both blocker and blocked)
      const blockedIds = await getBlockedUserIds(userId);
      const blockedSet = new Set(blockedIds.map(String));

      const payload = {
        userId,
        online,
        lastActiveAt: now.toISOString(),
      };
      for (const pid of partnerIds) {
        if (!blockedSet.has(pid)) {
          emitToUser(pid, "presence", payload);
        }
      }
    } catch {}
  };

  io.on("connection", (socket) => {
    // 1. Join user's personal room
    socket.join(socket.userId);

    // 2. Broadcast presence & update lastActiveAt
    User.updateOne(
      { _id: socket.userId },
      { $set: { lastActiveAt: new Date() } }
    ).catch(() => {});
    broadcastPresence(socket.userId, true);

    // 3. Staff room for support agents and admins
    if (socket.userRole === "admin" || socket.userRole === "support") {
      socket.join("admin_support_room");
    }

    // =========================================================================
    // SECTION 1: USER-TO-USER PROFILE MESSAGING
    // =========================================================================

    /**
     * Send direct message from one profile to another
     * Event: "message:send" or "send_message"
     */
    socket.on("message:send", async (data, callback) => {
      try {
        const {
          conversationId,
          toUserId,
          targetUserId,
          text,
          message,
          content,
          messageType = "text",
          attachmentUrl,
          replyToId,
        } = data || {};

        const msgText = (text || message || content || "").trim();
        const receiverTargetId = toUserId || targetUserId;

        if (!msgText && !attachmentUrl) {
          if (typeof callback === "function") callback({ success: false, error: "Message cannot be empty" });
          return socket.emit("error", { message: "Message cannot be empty" });
        }

        let conversation = null;
        let receiverId = null;

        // A. If conversationId provided, verify membership
        if (conversationId && mongoose.isValidObjectId(conversationId)) {
          conversation = await Conversation.findOne({
            _id: conversationId,
            participants: socket.userId,
          });
          if (conversation) {
            receiverId = conversation.participants.find(
              (p) => String(p) !== String(socket.userId)
            );
          }
        }

        // B. If no conversationId but receiverTargetId provided (direct profile-to-profile)
        if (!conversation && receiverTargetId && mongoose.isValidObjectId(receiverTargetId)) {
          if (String(receiverTargetId) === String(socket.userId)) {
            if (typeof callback === "function") callback({ success: false, error: "Cannot message yourself" });
            return socket.emit("error", { message: "Cannot message yourself" });
          }

          if (await isBlockedBetween(socket.userId, receiverTargetId)) {
            if (typeof callback === "function") callback({ success: false, error: "Cannot message this member" });
            return socket.emit("error", { message: "Cannot message this member" });
          }

          receiverId = receiverTargetId;

          // Check if conversation already exists
          conversation = await Conversation.findOne({
            participants: { $all: [socket.userId, receiverTargetId], $size: 2 },
          });

          if (!conversation) {
            const match = await Match.findOne({
              users: { $all: [socket.userId, receiverTargetId] },
              status: "active",
            });

            const convData = { participants: [socket.userId, receiverTargetId] };
            if (match?._id) convData.matchId = match._id;
            conversation = await Conversation.create(convData);
          }
        }

        if (!conversation || !receiverId) {
          if (typeof callback === "function") callback({ success: false, error: "Conversation not found" });
          return socket.emit("error", { message: "Conversation not found" });
        }

        if (await isBlockedBetween(socket.userId, receiverId)) {
          if (typeof callback === "function") callback({ success: false, error: "Cannot message this member" });
          return socket.emit("error", { message: "Cannot message this member" });
        }

        // Check match active status & paid entitlement gate
        if (conversation.matchId) {
          const match = await Match.findById(conversation.matchId).select("status").lean();
          if (match && match.status !== "active") {
            if (typeof callback === "function") callback({ success: false, error: "This match has ended" });
            return socket.emit("error", { message: "This match has ended" });
          }
        } else {
          const entitlements = await getEntitlements(socket.userId);
          if (!entitlements.canMessageBeforeMatch) {
            if (typeof callback === "function") callback({ success: false, error: "Upgrade to message before matching" });
            return socket.emit("error", { message: "Upgrade to message before matching" });
          }
        }

        // Validate replyToId if provided
        let targetReplyMsg = null;
        if (replyToId && mongoose.isValidObjectId(replyToId)) {
          targetReplyMsg = await Message.findById(replyToId).lean();
          if (
            !targetReplyMsg ||
            String(targetReplyMsg.conversationId) !== String(conversation._id)
          ) {
            if (typeof callback === "function") callback({ success: false, error: "Invalid reply target" });
            return socket.emit("error", { message: "Invalid reply target" });
          }
        }

        const receiverOnline = isUserOnline(receiverId);
        const now = new Date();

        // Create message
        const newMsg = await Message.create({
          conversationId: conversation._id,
          senderId: socket.userId,
          receiverId,
          messageType: attachmentUrl ? "image" : messageType,
          text: msgText || undefined,
          attachmentUrl: attachmentUrl || undefined,
          isDelivered: Boolean(receiverOnline),
          deliveredAt: receiverOnline ? now : undefined,
          isRead: false,
          isSeen: false,
          replyToId: targetReplyMsg?._id || undefined,
        });

        // Update conversation metadata
        await Conversation.updateOne(
          { _id: conversation._id },
          {
            $set: {
              lastMessageAt: newMsg.createdAt,
              lastMessagePreview: previewOf(newMsg),
              lastMessageSender: socket.userId,
            },
            $inc: { [`unread.${receiverId}`]: 1 },
            $pull: { archivedBy: receiverId },
          }
        );

        const msgPayload = {
          ...newMsg.toObject(),
          isSeen: newMsg.isRead,
          seenAt: newMsg.readAt,
          replyToId: newMsg.replyToId || null,
          replyTo: targetReplyMsg ? formatReplyTo(targetReplyMsg, socket.userId) : null,
          sender: {
            _id: socket.userId,
            fullName: socket.userFullName,
          },
        };

        // 1. Realtime emit to recipient only (never echo message:new to sender)
        emitToUser(receiverId, "message:new", msgPayload);

        // 2. Cross-device sync: notify other active sockets of the sender
        socket.to(String(socket.userId)).emit("message:sent", msgPayload);

        // 3. Acknowledge to the sending socket
        socket.emit("message:sent", msgPayload);
        if (typeof callback === "function") callback({ success: true, message: msgPayload });

        // 4. Delivered receipt if receiver online
        if (receiverOnline) {
          emitToUser(socket.userId, "message:delivered", {
            conversationId: conversation._id,
            messageIds: [String(newMsg._id)],
            messageId: newMsg._id,
            by: receiverId,
            deliveredTo: receiverId,
            at: now.toISOString(),
            deliveredAt: now,
          });
        }

        // 5. Check if thread is muted by receiver before sending push notification
        const isMutedByReceiver = conversation.mutedBy?.some(
          (m) =>
            String(m.userId) === String(receiverId) &&
            (!m.until || new Date(m.until) > now)
        );

        if (!isMutedByReceiver) {
          await notify({
            userId: receiverId,
            type: "message_received",
            title: socket.userFullName,
            body: previewOf(newMsg),
            data: { conversationId: conversation._id, messageId: newMsg._id },
          });
        }
      } catch (err) {
        console.error("Socket message:send error:", err);
        if (typeof callback === "function") callback({ success: false, error: err.message });
        socket.emit("error", { message: err.message });
      }
    });

    socket.on("send_message", (data, cb) => socket.listeners("message:send")[0](data, cb));

    /**
     * Send compliment from profile to profile
     * Event: "compliment:send", "send_compliment", "complement:send", "send_complement"
     */
    socket.on("compliment:send", async (data, callback) => {
      try {
        const {
          toUserId,
          targetUserId,
          recipientId,
          text,
          complementText,
          message,
        } = data || {};

        const targetId = toUserId || targetUserId || recipientId;
        const compText = (complementText || text || message || "").trim();

        if (!targetId || !mongoose.isValidObjectId(targetId)) {
          if (typeof callback === "function") callback({ success: false, error: "Valid targetUserId is required" });
          return socket.emit("error", { message: "Valid targetUserId is required" });
        }

        if (String(targetId) === String(socket.userId)) {
          if (typeof callback === "function") callback({ success: false, error: "Cannot compliment yourself" });
          return socket.emit("error", { message: "Cannot compliment yourself" });
        }

        if (!compText) {
          if (typeof callback === "function") callback({ success: false, error: "Compliment text is required" });
          return socket.emit("error", { message: "Compliment text is required" });
        }

        if (await isBlockedBetween(socket.userId, targetId)) {
          if (typeof callback === "function") callback({ success: false, error: "Cannot compliment this member" });
          return socket.emit("error", { message: "Cannot compliment this member" });
        }

        // 1. Save Like with complement flag and message
        await Like.findOneAndUpdate(
          { fromUserId: socket.userId, toUserId: targetId },
          {
            $set: {
              isComplement: true,
              complementText: compText,
            },
            $setOnInsert: {
              fromUserId: socket.userId,
              toUserId: targetId,
              status: "pending",
            },
          },
          { upsert: true, new: true }
        );

        // 2. Check mutual like -> match
        const mutual = await Like.findOne({
          fromUserId: targetId,
          toUserId: socket.userId,
        });

        let match = null;
        let isMatch = false;
        let conversation = null;
        if (mutual) {
          const matchRes = await ensureMatch(socket.userId, targetId);
          match = matchRes.match;
          conversation = matchRes.conversation;
          isMatch = true;

          const currentUser = await User.findById(socket.userId).select("fullName").lean();
          await announceMatch({
            match,
            conversation,
            names: {
              [String(socket.userId)]: currentUser?.fullName,
            },
          });
        }

        // 3. Find or open conversation thread
        if (!conversation) {
          conversation = await Conversation.findOne({
            participants: { $all: [socket.userId, targetId], $size: 2 },
          });
        }

        if (!conversation) {
          const convData = { participants: [socket.userId, targetId] };
          if (match?._id) convData.matchId = match._id;
          conversation = await Conversation.create(convData);
        }

        // 4. Save compliment as the thread's initial message
        const msg = await Message.create({
          conversationId: conversation._id,
          senderId: socket.userId,
          receiverId: targetId,
          messageType: "text",
          text: compText,
        });

        // 5. Update conversation
        await Conversation.updateOne(
          { _id: conversation._id },
          {
            $set: {
              lastMessageAt: msg.createdAt,
              lastMessagePreview: `💌 Compliment: ${compText}`,
              lastMessageSender: socket.userId,
            },
            $inc: { [`unread.${targetId}`]: 1 },
            $pull: { archivedBy: targetId },
          }
        );

        const complimentPayload = {
          fromUserId: socket.userId,
          toUserId: targetId,
          sender: {
            _id: socket.userId,
            fullName: socket.userFullName,
            gender: socket.userGender,
          },
          complementText: compText,
          conversationId: conversation._id,
          message: msg,
          isMatch,
          createdAt: msg.createdAt,
        };

        // Realtime emit to target recipient
        emitToUser(targetId, "compliment:new", complimentPayload);
        emitToUser(targetId, "complement_received", complimentPayload);
        emitToUser(targetId, "message:new", msg);

        // Emit confirmation to sender
        socket.emit("compliment:sent", complimentPayload);
        if (typeof callback === "function") callback({ success: true, data: complimentPayload });

        // In-app / Push notification
        await notify({
          userId: targetId,
          type: "complement_received",
          title: "You received a compliment!",
          body: `${socket.userFullName}: "${compText}"`,
          data: { fromUserId: socket.userId, conversationId: conversation._id },
        });
      } catch (err) {
        console.error("Socket compliment:send error:", err);
        if (typeof callback === "function") callback({ success: false, error: err.message });
        socket.emit("error", { message: err.message });
      }
    });

    socket.on("send_compliment", (data, cb) => socket.listeners("compliment:send")[0](data, cb));
    socket.on("complement:send", (data, cb) => socket.listeners("compliment:send")[0](data, cb));
    socket.on("send_complement", (data, cb) => socket.listeners("compliment:send")[0](data, cb));

    /**
     * Join / Leave conversation room (with membership validation & callback support)
     */
    socket.on("conversation:join", async (data, callback) => {
      try {
        const conversationId =
          typeof data === "string" ? data : data?.conversationId;
        if (!conversationId || !mongoose.isValidObjectId(conversationId)) {
          if (typeof callback === "function") {
            callback({ success: false, error: "Invalid conversationId" });
          }
          return;
        }

        const conversation = await Conversation.findOne({
          _id: conversationId,
          participants: socket.userId,
        }).select("_id");

        if (conversation) {
          socket.join("conversation:" + conversationId);
          if (typeof callback === "function") callback({ success: true });
        } else {
          if (typeof callback === "function") {
            callback({ success: false, error: "Not a member of this conversation" });
          }
        }
      } catch (err) {
        if (typeof callback === "function") {
          callback({ success: false, error: err.message });
        }
      }
    });

    socket.on("conversation:leave", (data, callback) => {
      const conversationId =
        typeof data === "string" ? data : data?.conversationId;
      if (conversationId) socket.leave("conversation:" + conversationId);
      if (typeof callback === "function") callback({ success: true });
    });

    /**
     * Delivered receipts (broadcasts to sender(s) only with standardized payload)
     */
    socket.on("message:delivered", async (data, callback) => {
      try {
        const { conversationId, messageId } = data || {};
        const now = new Date();

        if (messageId && mongoose.isValidObjectId(messageId)) {
          const msg = await Message.findOne({
            _id: messageId,
            receiverId: socket.userId,
          });

          if (msg) {
            if (!msg.isDelivered) {
              msg.isDelivered = true;
              msg.deliveredAt = now;
              await msg.save();
            }

            const receiptPayload = {
              conversationId: String(msg.conversationId),
              messageIds: [String(msg._id)],
              messageId: msg._id,
              by: socket.userId,
              deliveredTo: socket.userId,
              at: now.toISOString(),
              deliveredAt: now,
            };

            // Emit ONLY to the sender:
            emitToUser(msg.senderId, "message:delivered", receiptPayload);

            if (typeof callback === "function") {
              callback({ success: true, deliveredAt: now, messageIds: [String(msg._id)] });
            }
            return;
          }
        }

        if (conversationId && mongoose.isValidObjectId(conversationId)) {
          const conversation = await Conversation.findOne({
            _id: conversationId,
            participants: socket.userId,
          }).select("participants");

          if (!conversation) {
            if (typeof callback === "function") callback({ success: false, error: "Conversation not found" });
            return;
          }

          const undelivered = await Message.find({
            conversationId,
            receiverId: socket.userId,
            isDelivered: false,
          }).select("_id senderId");

          const messageIds = undelivered.map((m) => String(m._id));

          if (messageIds.length > 0) {
            await Message.updateMany(
              { _id: { $in: undelivered.map((m) => m._id) } },
              { $set: { isDelivered: true, deliveredAt: now } }
            );

            // Group by senderId to emit only to the affected sender(s)
            const bySender = new Map();
            for (const m of undelivered) {
              const sid = String(m.senderId);
              if (!bySender.has(sid)) bySender.set(sid, []);
              bySender.get(sid).push(String(m._id));
            }

            for (const [senderId, ids] of bySender.entries()) {
              const receiptPayload = {
                conversationId,
                messageIds: ids,
                messageId: ids[ids.length - 1],
                by: socket.userId,
                deliveredTo: socket.userId,
                at: now.toISOString(),
                deliveredAt: now,
              };
              emitToUser(senderId, "message:delivered", receiptPayload);
            }
          }

          if (typeof callback === "function") {
            callback({ success: true, deliveredAt: now, messageIds });
          }
        }
      } catch (err) {
        if (typeof callback === "function") callback({ success: false, error: err.message });
      }
    });

    socket.on("mark_delivered", (data, cb) => socket.listeners("message:delivered")[0](data, cb));

    /**
     * Read / Seen receipts (broadcasts to sender(s) only with standardized payload)
     */
    socket.on("message:seen", async (data, callback) => {
      try {
        const { conversationId, messageId } = data || {};
        const now = new Date();

        if (messageId && mongoose.isValidObjectId(messageId)) {
          const msg = await Message.findOne({
            _id: messageId,
            receiverId: socket.userId,
          });

          if (msg) {
            if (!msg.isRead || !msg.isSeen) {
              msg.isRead = true;
              msg.readAt = now;
              msg.isSeen = true;
              msg.seenAt = now;
              msg.isDelivered = true;
              if (!msg.deliveredAt) msg.deliveredAt = now;
              await msg.save();

              await Conversation.updateOne(
                { _id: msg.conversationId, [`unread.${socket.userId}`]: { $gt: 0 } },
                { $inc: { [`unread.${socket.userId}`]: -1 } }
              );
            }

            const receiptPayload = {
              conversationId: String(msg.conversationId),
              messageIds: [String(msg._id)],
              messageId: msg._id,
              by: socket.userId,
              readBy: socket.userId,
              seenBy: socket.userId,
              at: now.toISOString(),
              readAt: now,
              seenAt: now,
            };

            // Emit ONLY to the sender:
            emitToUser(msg.senderId, "message:read", receiptPayload);
            emitToUser(msg.senderId, "message:seen", receiptPayload);

            if (typeof callback === "function") {
              callback({ success: true, readAt: now, messageIds: [String(msg._id)] });
            }
            return;
          }
        }

        if (conversationId && mongoose.isValidObjectId(conversationId)) {
          const conversation = await Conversation.findOne({
            _id: conversationId,
            participants: socket.userId,
          }).select("participants");

          if (!conversation) {
            if (typeof callback === "function") callback({ success: false, error: "Conversation not found" });
            return;
          }

          const unreadMsgs = await Message.find({
            conversationId,
            receiverId: socket.userId,
            isRead: false,
          }).select("_id senderId");

          const messageIds = unreadMsgs.map((m) => String(m._id));

          if (messageIds.length > 0) {
            await Message.updateMany(
              { _id: { $in: unreadMsgs.map((m) => m._id) } },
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
              { _id: conversationId },
              { $set: { [`unread.${socket.userId}`]: 0 } }
            );

            // Group by senderId to emit only to the affected sender(s)
            const bySender = new Map();
            for (const m of unreadMsgs) {
              const sid = String(m.senderId);
              if (!bySender.has(sid)) bySender.set(sid, []);
              bySender.get(sid).push(String(m._id));
            }

            for (const [senderId, ids] of bySender.entries()) {
              const receiptPayload = {
                conversationId,
                messageIds: ids,
                messageId: ids[ids.length - 1],
                by: socket.userId,
                readBy: socket.userId,
                seenBy: socket.userId,
                at: now.toISOString(),
                readAt: now,
                seenAt: now,
              };
              emitToUser(senderId, "message:read", receiptPayload);
              emitToUser(senderId, "message:seen", receiptPayload);
            }
          }

          if (typeof callback === "function") {
            callback({ success: true, readAt: now, messageIds });
          }
        }
      } catch (err) {
        if (typeof callback === "function") callback({ success: false, error: err.message });
      }
    });

    socket.on("message:read", (data, cb) => socket.listeners("message:seen")[0](data, cb));
    socket.on("mark_read", (data, cb) => socket.listeners("message:seen")[0](data, cb));
    socket.on("mark_seen", (data, cb) => socket.listeners("message:seen")[0](data, cb));

    /**
     * Typing indicators (relays to the other participant only, with ack)
     */
    socket.on("typing", async (data, callback) => {
      try {
        const conversationId =
          typeof data === "string" ? data : data?.conversationId;
        const target = data?.to || data?.toUserId || data?.targetUserId;

        let targetId = target;
        let convId = conversationId;

        if (convId && mongoose.isValidObjectId(convId)) {
          const conversation = await Conversation.findOne({
            _id: convId,
            participants: socket.userId,
          }).select("participants");

          if (conversation) {
            targetId = conversation.participants.find(
              (p) => String(p) !== String(socket.userId)
            );
          }
        }

        if (targetId && mongoose.isValidObjectId(targetId)) {
          if (!(await isBlockedBetween(socket.userId, targetId))) {
            const payload = {
              conversationId: convId || null,
              from: socket.userId,
            };
            // Relay to the other participant only:
            emitToUser(targetId, "typing", payload);
          }
        }

        if (typeof callback === "function") callback({ success: true });
      } catch (err) {
        if (typeof callback === "function") {
          callback({ success: false, error: err.message });
        }
      }
    });

    socket.on("stop_typing", async (data, callback) => {
      try {
        const conversationId =
          typeof data === "string" ? data : data?.conversationId;
        const target = data?.to || data?.toUserId || data?.targetUserId;

        let targetId = target;
        let convId = conversationId;

        if (convId && mongoose.isValidObjectId(convId)) {
          const conversation = await Conversation.findOne({
            _id: convId,
            participants: socket.userId,
          }).select("participants");

          if (conversation) {
            targetId = conversation.participants.find(
              (p) => String(p) !== String(socket.userId)
            );
          }
        }

        if (targetId && mongoose.isValidObjectId(targetId)) {
          const payload = {
            conversationId: convId || null,
            from: socket.userId,
          };
          emitToUser(targetId, "stop_typing", payload);
        }

        if (typeof callback === "function") callback({ success: true });
      } catch (err) {
        if (typeof callback === "function") {
          callback({ success: false, error: err.message });
        }
      }
    });

    // =========================================================================
    // SECTION 2: CUSTOMER SUPPORT TICKET SYSTEM (REALTIME SOCKET.IO)
    // =========================================================================

    /**
     * Join support ticket room
     * Event: "ticket:join" or "support:join"
     */
    socket.on("ticket:join", async ({ ticketId }, callback) => {
      try {
        if (!ticketId || !mongoose.isValidObjectId(ticketId)) {
          if (typeof callback === "function") callback({ success: false, error: "Invalid ticketId" });
          return;
        }

        const ticket = await SupportTicket.findById(ticketId).lean();
        if (!ticket) {
          if (typeof callback === "function") callback({ success: false, error: "Ticket not found" });
          return;
        }

        const isOwner = String(ticket.userId) === String(socket.userId);
        const isAdmin = socket.userRole === "admin" || socket.userRole === "support";

        if (!isOwner && !isAdmin) {
          if (typeof callback === "function") callback({ success: false, error: "Access denied" });
          return;
        }

        socket.join("ticket:" + ticketId);
        socket.emit("ticket:joined", { ticketId });
        if (typeof callback === "function") callback({ success: true, ticketId });
      } catch (err) {
        if (typeof callback === "function") callback({ success: false, error: err.message });
      }
    });

    socket.on("support:join", (data, cb) => socket.listeners("ticket:join")[0](data, cb));

    /**
     * Leave support ticket room
     */
    socket.on("ticket:leave", ({ ticketId }) => {
      if (ticketId) socket.leave("ticket:" + ticketId);
    });

    socket.on("support:leave", (data) => socket.listeners("ticket:leave")[0](data));

    /**
     * Create support ticket via socket
     * Event: "ticket:create" or "support:create_ticket"
     */
    socket.on("ticket:create", async (data, callback) => {
      try {
        const {
          subject,
          category = "general",
          priority = "medium",
          text,
          message,
          attachments = [],
        } = data || {};

        const msgText = (text || message || "").trim();

        if (!subject || !subject.trim()) {
          if (typeof callback === "function") callback({ success: false, error: "Subject is required" });
          return socket.emit("error", { message: "Subject is required" });
        }

        if (!msgText) {
          if (typeof callback === "function") callback({ success: false, error: "Initial message text is required" });
          return socket.emit("error", { message: "Initial message text is required" });
        }

        const initialMsg = {
          senderId: socket.userId,
          senderRole: "user",
          senderName: socket.userFullName,
          text: msgText,
          attachments: Array.isArray(attachments) ? attachments : [],
        };

        const ticket = await SupportTicket.create({
          userId: socket.userId,
          subject: subject.trim(),
          category,
          priority,
          status: "open",
          messages: [initialMsg],
          lastMessageAt: new Date(),
          lastMessagePreview: msgText.slice(0, 150),
        });

        // Join ticket room immediately
        socket.join("ticket:" + ticket._id);

        const payload = ticket.toObject();

        socket.emit("ticket:created", payload);
        emitToRoom("admin_support_room", "ticket:new", payload);

        if (typeof callback === "function") callback({ success: true, ticket: payload });
      } catch (err) {
        console.error("Socket ticket:create error:", err);
        if (typeof callback === "function") callback({ success: false, error: err.message });
        socket.emit("error", { message: err.message });
      }
    });

    socket.on("support:create_ticket", (data, cb) => socket.listeners("ticket:create")[0](data, cb));

    /**
     * Send message / reply in support ticket
     * Event: "ticket:message" or "support:send_message"
     */
    socket.on("ticket:message", async (data, callback) => {
      try {
        const { ticketId, text, message, attachments = [] } = data || {};
        const msgText = (text || message || "").trim();

        if (!ticketId || !mongoose.isValidObjectId(ticketId)) {
          if (typeof callback === "function") callback({ success: false, error: "Invalid ticketId" });
          return socket.emit("error", { message: "Invalid ticketId" });
        }

        if (!msgText && (!Array.isArray(attachments) || !attachments.length)) {
          if (typeof callback === "function") callback({ success: false, error: "Message cannot be empty" });
          return socket.emit("error", { message: "Message cannot be empty" });
        }

        const ticket = await SupportTicket.findById(ticketId);
        if (!ticket) {
          if (typeof callback === "function") callback({ success: false, error: "Support ticket not found" });
          return socket.emit("error", { message: "Support ticket not found" });
        }

        const isOwner = String(ticket.userId) === String(socket.userId);
        const isAdmin = socket.userRole === "admin" || socket.userRole === "support";

        if (!isOwner && !isAdmin) {
          if (typeof callback === "function") callback({ success: false, error: "Access denied" });
          return socket.emit("error", { message: "Access denied" });
        }

        const senderRole = isAdmin && !isOwner ? "support" : "user";
        const newTicketMsg = {
          senderId: socket.userId,
          senderRole,
          senderName:
            socket.userFullName || (senderRole === "support" ? "Support Agent" : "User"),
          text: msgText,
          attachments: Array.isArray(attachments) ? attachments : [],
          createdAt: new Date(),
        };

        ticket.messages.push(newTicketMsg);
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

        // Realtime broadcast to ticket room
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

        if (typeof callback === "function") {
          callback({ success: true, message: addedMessage, status: ticket.status });
        }
      } catch (err) {
        console.error("Socket ticket:message error:", err);
        if (typeof callback === "function") callback({ success: false, error: err.message });
        socket.emit("error", { message: err.message });
      }
    });

    socket.on("support:send_message", (data, cb) => socket.listeners("ticket:message")[0](data, cb));

    /**
     * Update ticket status via socket
     * Event: "ticket:status" or "support:update_status"
     */
    socket.on("ticket:status", async (data, callback) => {
      try {
        const { ticketId, status } = data || {};
        if (!ticketId || !status || !mongoose.isValidObjectId(ticketId)) {
          if (typeof callback === "function") callback({ success: false, error: "Invalid ticketId or status" });
          return;
        }

        const ticket = await SupportTicket.findById(ticketId);
        if (!ticket) {
          if (typeof callback === "function") callback({ success: false, error: "Ticket not found" });
          return;
        }

        const isOwner = String(ticket.userId) === String(socket.userId);
        const isAdmin = socket.userRole === "admin" || socket.userRole === "support";

        if (!isOwner && !isAdmin) {
          if (typeof callback === "function") callback({ success: false, error: "Access denied" });
          return;
        }

        if (!isAdmin && status !== "closed") {
          if (typeof callback === "function") callback({ success: false, error: "Users can only close tickets" });
          return;
        }

        ticket.status = status;
        await ticket.save();

        const payload = { ticketId: ticket._id, status: ticket.status };
        emitToRoom("ticket:" + ticket._id, "ticket:status_changed", payload);
        emitToUser(ticket.userId, "ticket:status_changed", payload);
        emitToRoom("admin_support_room", "ticket:status_changed", payload);

        if (typeof callback === "function") callback({ success: true, status: ticket.status });
      } catch (err) {
        if (typeof callback === "function") callback({ success: false, error: err.message });
      }
    });

    socket.on("support:update_status", (data, cb) => socket.listeners("ticket:status")[0](data, cb));

    /**
     * Typing in support ticket
     */
    socket.on("ticket:typing", ({ ticketId }) => {
      if (ticketId) {
        socket.to("ticket:" + ticketId).emit("ticket:typing", {
          ticketId,
          from: socket.userId,
          fromName: socket.userFullName,
        });
      }
    });

    socket.on("support:typing", (data) => socket.listeners("ticket:typing")[0](data));

    // =========================================================================
    // SECTION 3: DISCONNECTION & PRESENCE
    // =========================================================================
    socket.on("disconnect", () => {
      const stillOnline = isUserOnline(socket.userId);
      if (!stillOnline) {
        User.updateOne(
          { _id: socket.userId },
          { $set: { lastActiveAt: new Date() } }
        ).catch(() => {});
        broadcastPresence(socket.userId, false);
      }
    });
  });

  setIo(io);
  return io;
};
