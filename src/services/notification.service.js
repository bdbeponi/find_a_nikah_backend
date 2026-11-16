import { Notification } from "../models/notification.model.js";
import { User } from "../models/user.model.js";
import { Profile } from "../models/profile.model.js";
import { ProfilePhoto } from "../models/profilePhoto.model.js";
import { emitToUser } from "../socket/emit.js";
import { sendPushNotification } from "./fcm.service.js";

export const TYPE_NORMALIZATION = {
  like_received: "like",
  match_created: "match",
  complement_received: "compliment",
  message_received: "message",
};

export const cleanPhotoUrl = (url) => {
  if (!url || typeof url !== "string") return "";
  const trimmed = url.trim();
  if (trimmed.startsWith("http://localhost:") || trimmed.startsWith("http://127.0.0.1:")) {
    const idx = trimmed.indexOf("/public/upload");
    if (idx !== -1) return trimmed.substring(idx);
    try {
      const parsed = new URL(trimmed);
      return parsed.pathname;
    } catch {
      return trimmed;
    }
  }
  return trimmed;
};

/**
 * Writes a notification, pushes real-time event via socket, and sends FCM push notification.
 * Never throws.
 */
export const notify = async ({
  userId,
  actorId,
  actor,
  type,
  title,
  body,
  data = {},
  postId,
  conversationId,
}) => {
  try {
    const normType = TYPE_NORMALIZATION[type] || type;

    // Fetch recipient user settings to respect notification switches
    const recipient = await User.findById(userId).select("settings").lean();
    const settings = recipient?.settings || {};

    // Chat messages bypass Bell Notification creation (B3)
    if (normType === "message") {
      if (settings.messageNotifications !== false) {
        sendPushNotification({
          userIds: [userId],
          type: "message",
          title,
          body,
          data: {
            ...data,
            type: "message",
            conversationId: conversationId || data.conversationId,
            messageId: data.messageId,
            senderId: actorId || data.senderId || data.userId,
          },
        }).catch((pushErr) => {
          console.warn("⚠️ [FCM] Message push failed:", pushErr.message);
        });
      }
      return { bypassed: true, type: "message" };
    }

    // Resolve actor details if not directly passed (B4 & B5)
    let resolvedActorId =
      actorId || actor?.id || data.actorId || data.userId || data.senderId || null;
    let resolvedActor = actor || null;

    if (!resolvedActor && resolvedActorId) {
      try {
        const [u, p, ph] = await Promise.all([
          User.findById(resolvedActorId).select("fullName name").lean(),
          Profile.findOne({ userId: resolvedActorId }).select("images").lean(),
          ProfilePhoto.findOne({ userId: resolvedActorId, isApproved: true, visibility: "public" })
            .select("url isPrimary")
            .sort({ isPrimary: -1 })
            .lean(),
        ]);

        if (u) {
          const rawPhoto = ph?.url || p?.images?.[0] || "";
          resolvedActor = {
            id: String(u._id),
            name: u.fullName || u.name || "Member",
            photoUrl: cleanPhotoUrl(rawPhoto),
          };
        }
      } catch (err) {
        console.warn("⚠️ [Notification] Actor resolution error:", err.message);
      }
    }

    if (resolvedActor?.photoUrl) {
      resolvedActor.photoUrl = cleanPhotoUrl(resolvedActor.photoUrl);
    }

    const resolvedPostId = postId || data.postId || null;
    const resolvedConversationId = conversationId || data.conversationId || null;

    // 1. Create Bell Notification in DB
    const notification = await Notification.create({
      userId,
      actorId: resolvedActorId,
      actor: resolvedActor,
      postId: resolvedPostId,
      conversationId: resolvedConversationId,
      type: normType,
      title,
      body,
      data: {
        ...data,
        type: normType,
        postId: resolvedPostId,
        conversationId: resolvedConversationId,
        actor: resolvedActor,
        actorId: resolvedActorId,
        userId: resolvedActor?.id || (resolvedActorId ? String(resolvedActorId) : undefined),
      },
    });

    const unreadCount = await Notification.countDocuments({
      userId,
      isRead: false,
      type: { $nin: ["message", "message_received"] },
    });

    // Formatted row matching B4, B5, B6
    const formattedRow = {
      ...notification.toObject(),
      id: String(notification._id),
      type: normType,
      actor: resolvedActor,
      userId: resolvedActor?.id || (resolvedActorId ? String(resolvedActorId) : String(userId)),
      recipientId: String(userId),
      postId: resolvedPostId,
      conversationId: resolvedConversationId,
    };

    // 2. Real-time socket events: new notification and updated badge count (C1)
    emitToUser(userId, "notification:new", formattedRow);
    emitToUser(userId, "notification:badge", { unreadCount });

    // 3. Check user settings switches before dispatching FCM push (C8)
    let allowPush = true;
    if (normType === "like" && settings.likeNotifications === false) {
      allowPush = false;
    } else if (
      (normType === "match" || normType === "compliment") &&
      settings.matchNotifications === false
    ) {
      allowPush = false;
    } else if (
      ["feed_like", "feed_comment", "feed_reply", "support_reply", "ticket_updated"].includes(
        normType
      ) &&
      settings.activityNotifications === false
    ) {
      allowPush = false;
    }

    if (allowPush) {
      sendPushNotification({
        userIds: [userId],
        type: normType,
        title,
        body,
        data: {
          ...data,
          type: normType,
          id: String(notification._id),
          notificationId: String(notification._id),
          userId: resolvedActor?.id || (resolvedActorId ? String(resolvedActorId) : ""),
          actor: resolvedActor ? JSON.stringify(resolvedActor) : undefined,
          postId: resolvedPostId ? String(resolvedPostId) : undefined,
          conversationId: resolvedConversationId ? String(resolvedConversationId) : undefined,
        },
        badge: unreadCount,
      }).catch((pushErr) => {
        console.warn(`⚠️ [FCM] Background push failed (${normType}):`, pushErr.message);
      });
    }

    return notification;
  } catch (err) {
    console.error(`⚠️ notification (${type}) failed for ${userId} -`, err.message);
    return null;
  }
};
