import { asyncHandler } from "../utils/asyncHandler.js";
import { ApiError } from "../utils/apiError.js";
import { ApiResponse } from "../utils/apiResponse.js";
import { Notification } from "../models/notification.model.js";
import { User } from "../models/user.model.js";
import { Profile } from "../models/profile.model.js";
import { ProfilePhoto } from "../models/profilePhoto.model.js";
import { emitToUser } from "../socket/emit.js";
import { cleanPhotoUrl, TYPE_NORMALIZATION } from "../services/notification.service.js";

/**
 * GET /api/v1/notifications
 * Supports both cursor-based (?cursor=...&limit=20) and page-based (?page=...&limit=20) pagination.
 * Excludes chat messages (B3). Returns normalized types and rich actor objects.
 */
const listNotifications = asyncHandler(async (req, res) => {
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 50);
  const cursor = req.query.cursor ? String(req.query.cursor).trim() : null;
  const page = parseInt(req.query.page, 10);

  // Chat messages do not appear in the Bell list (B3)
  const filter = {
    userId: req.user._id,
    type: { $nin: ["message", "message_received"] },
  };

  if (req.query.unread === "true") {
    filter.isRead = false;
  }

  if (req.query.type) {
    const rawType = String(req.query.type).trim();
    // Allow querying by normalized type or legacy type
    const matchingTypes = Object.entries(TYPE_NORMALIZATION)
      .filter(([legacy, norm]) => norm === rawType || legacy === rawType)
      .map(([legacy]) => legacy);
    matchingTypes.push(rawType);
    filter.type = { $in: [...new Set(matchingTypes)] };
  }

  // Cursor takes precedence if provided; otherwise page-based skip
  if (cursor) {
    filter._id = { $lt: cursor };
  }

  const skip = !cursor && page && page > 1 ? (page - 1) * limit : 0;

  const [rawRows, totalCount, unreadCount] = await Promise.all([
    Notification.find(filter)
      .sort({ _id: -1 })
      .skip(skip)
      .limit(limit + 1)
      .lean(),
    Notification.countDocuments({
      userId: req.user._id,
      type: { $nin: ["message", "message_received"] },
    }),
    Notification.countDocuments({
      userId: req.user._id,
      isRead: false,
      type: { $nin: ["message", "message_received"] },
    }),
  ]);

  const hasMore = rawRows.length > limit;
  const slicedRows = hasMore ? rawRows.slice(0, limit) : rawRows;
  const nextCursor = hasMore ? String(slicedRows[slicedRows.length - 1]._id) : null;

  // Batch populate missing actors for legacy or incomplete rows
  const missingActorUserIds = [];
  slicedRows.forEach((r) => {
    if (!r.actor || !r.actor.id) {
      const candidateId = r.actorId || r.data?.actorId || r.data?.userId || r.data?.senderId;
      if (candidateId && String(candidateId) !== String(req.user._id)) {
        missingActorUserIds.push(String(candidateId));
      }
    }
  });

  const actorMap = new Map();
  if (missingActorUserIds.length > 0) {
    const [users, profiles, photos] = await Promise.all([
      User.find({ _id: { $in: missingActorUserIds } }).select("fullName name").lean(),
      Profile.find({ userId: { $in: missingActorUserIds } }).select("userId images").lean(),
      ProfilePhoto.find({
        userId: { $in: missingActorUserIds },
        isApproved: true,
        visibility: "public",
      })
        .select("userId url isPrimary")
        .sort({ isPrimary: -1 })
        .lean(),
    ]);

    const photoByUser = new Map();
    photos.forEach((ph) => {
      if (!photoByUser.has(String(ph.userId))) {
        photoByUser.set(String(ph.userId), ph.url);
      }
    });

    const profileByUser = new Map(profiles.map((p) => [String(p.userId), p]));

    users.forEach((u) => {
      const uid = String(u._id);
      const photo = photoByUser.get(uid) || profileByUser.get(uid)?.images?.[0] || "";
      actorMap.set(uid, {
        id: uid,
        name: u.fullName || u.name || "Member",
        photoUrl: cleanPhotoUrl(photo),
      });
    });
  }

  // Format and enrich each notification row
  const formattedItems = slicedRows.map((row) => {
    const normType = TYPE_NORMALIZATION[row.type] || row.type;
    const actorCandId =
      row.actorId || row.actor?.id || row.data?.actorId || row.data?.userId || row.data?.senderId;

    let actor = row.actor;
    if ((!actor || !actor.id) && actorCandId && actorMap.has(String(actorCandId))) {
      actor = actorMap.get(String(actorCandId));
    }

    if (actor?.photoUrl) {
      actor = { ...actor, photoUrl: cleanPhotoUrl(actor.photoUrl) };
    }

    // B5: userId on the returned row points to the actor's ID so tap opens their profile
    const targetUserId =
      actor?.id ||
      (actorCandId ? String(actorCandId) : null) ||
      (row.data?.userId ? String(row.data.userId) : String(row.userId));

    return {
      ...row,
      id: String(row._id),
      type: normType,
      actor: actor || null,
      userId: targetUserId,
      recipientId: String(row.userId),
      postId: row.postId ? String(row.postId) : row.data?.postId ? String(row.data.postId) : null,
      conversationId: row.conversationId
        ? String(row.conversationId)
        : row.data?.conversationId
        ? String(row.data.conversationId)
        : null,
      matchId: row.data?.matchId ? String(row.data.matchId) : null,
    };
  });

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        notifications: formattedItems,
        items: formattedItems,
        nextCursor,
        hasMore,
        unreadCount,
        pagination: {
          page: page || (cursor ? null : 1),
          limit,
          totalCount,
          totalPages: Math.ceil(totalCount / limit),
          hasMore,
          nextCursor,
        },
      },
      "Notifications"
    )
  );
});

/**
 * GET /api/v1/notifications/unread-count
 * The bell badge count on app open and resume.
 * Answers with both { count, unreadCount } to satisfy any caller format.
 */
const getUnreadCount = asyncHandler(async (req, res) => {
  const count = await Notification.countDocuments({
    userId: req.user._id,
    isRead: false,
    type: { $nin: ["message", "message_received"] },
  });

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        count,
        unreadCount: count,
      },
      "Unread count"
    )
  );
});

/**
 * POST or PATCH /api/v1/notifications/:id/read
 * Mark a single notification read and emit updated bell badge count
 */
const markOneRead = asyncHandler(async (req, res) => {
  const notification = await Notification.findOneAndUpdate(
    { _id: req.params.id, userId: req.user._id },
    { $set: { isRead: true, readAt: new Date() } },
    { new: true }
  ).lean();

  if (!notification) throw new ApiError(404, "Notification not found");

  const unreadCount = await Notification.countDocuments({
    userId: req.user._id,
    isRead: false,
    type: { $nin: ["message", "message_received"] },
  });

  // Real-time badge update (C1)
  emitToUser(req.user._id, "notification:badge", { unreadCount });

  const normType = TYPE_NORMALIZATION[notification.type] || notification.type;
  const formatted = {
    ...notification,
    id: String(notification._id),
    type: normType,
    unreadCount,
  };

  return res.status(200).json(new ApiResponse(200, formatted, "Marked as read"));
});

/**
 * POST or PATCH /api/v1/notifications/read-all
 * Mark all bell notifications read and zero out the bell badge
 */
const markAllRead = asyncHandler(async (req, res) => {
  const result = await Notification.updateMany(
    {
      userId: req.user._id,
      isRead: false,
      type: { $nin: ["message", "message_received"] },
    },
    { $set: { isRead: true, readAt: new Date() } }
  );

  // Real-time badge update (C1)
  emitToUser(req.user._id, "notification:badge", { unreadCount: 0 });

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        marked: result.modifiedCount,
        unreadCount: 0,
      },
      "All marked as read"
    )
  );
});

/**
 * DELETE /api/v1/notifications/:id
 * Delete a notification row and emit updated bell badge count
 */
const removeNotification = asyncHandler(async (req, res) => {
  const removed = await Notification.findOneAndDelete({
    _id: req.params.id,
    userId: req.user._id,
  });

  if (!removed) throw new ApiError(404, "Notification not found");

  const unreadCount = await Notification.countDocuments({
    userId: req.user._id,
    isRead: false,
    type: { $nin: ["message", "message_received"] },
  });

  // Real-time badge update (C1)
  emitToUser(req.user._id, "notification:badge", { unreadCount });

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        id: String(removed._id),
        unreadCount,
      },
      "Notification removed"
    )
  );
});

export {
  listNotifications,
  getUnreadCount,
  markOneRead,
  markAllRead,
  removeNotification,
};
