import { asyncHandler } from "../utils/asyncHandler.js";
import { ApiError } from "../utils/apiError.js";
import { ApiResponse } from "../utils/apiResponse.js";
import { User } from "../models/user.model.js";
import { Profile } from "../models/profile.model.js";
import { ProfilePhoto } from "../models/profilePhoto.model.js";
import { Like } from "../models/like.model.js";
import { Pass } from "../models/pass.model.js";
import { Match } from "../models/match.model.js";
import { Block } from "../models/block.model.js";
import { Report } from "../models/report.model.js";
import { Favorite } from "../models/favorite.model.js";
import { Conversation } from "../models/conversation.model.js";
import { Message } from "../models/message.model.js";
import { getEntitlements } from "../services/entitlement.service.js";
import { getBlockedUserIds, isBlockedBetween } from "../services/block.service.js";
import { announceMatch, ensureMatch } from "../services/match.service.js";
import { notify } from "../services/notification.service.js";
import { emitToUser, isUserOnline } from "../socket/emit.js";
import { buildPaginationMeta, getPagination } from "../utils/pagination.js";
import {
  ACCOUNT_STATUS,
  PROFILE_STATUS,
  REPORT_REASONS,
  POST_REPORT_REASONS,
  COMMENT_REPORT_REASONS,
  USER_REPORT_REASONS,
  REPORT_REASON_LABELS,
} from "../constants.js";
import { toCards } from "./discovery.controllers.js";

/** Midnight this morning, for the daily like counter. */
const startOfToday = () => {
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  return now;
};

/**
 * The checks every "do something to another member" endpoint shares.
 *
 * One function rather than four copies: the likes, blocks and reports paths all
 * need the same three answers, and a check that exists in three of the four
 * places is the one that gets exploited.
 */
const resolveTarget = async (viewer, targetId, { requirePublished = true, allowBlocked = false } = {}) => {
  if (String(targetId) === String(viewer._id)) {
    throw new ApiError(400, "That is you");
  }

  const target = await User.findById(targetId).select(
    "fullName accountStatus gender"
  );

  if (!target || target.accountStatus !== ACCOUNT_STATUS.ACTIVE) {
    throw new ApiError(404, "Member not found");
  }

  if (!allowBlocked && (await isBlockedBetween(viewer._id, targetId))) {
    // Same 404 a missing account gets. A 403 here confirms they exist, which is
    // the one thing somebody who has just been blocked wants confirmed.
    throw new ApiError(404, "Member not found");
  }

  if (requirePublished) {
    const profile = await Profile.findOne({ userId: targetId })
      .select("profileStatus isDiscoverable")
      .lean();

    if (
      profile &&
      (profile.profileStatus === PROFILE_STATUS.REJECTED ||
        profile.profileStatus === PROFILE_STATUS.HIDDEN)
    ) {
      throw new ApiError(404, "Member not found");
    }
  }

  return target;
};

/**
 * POST /api/v1/likes/:userId
 *
 * A second tap does not fail. The unique index means the insert throws E11000,
 * and rather than answering "you already did that" the handler carries on to
 * the match check - which is what repairs a first attempt that crashed between
 * writing the like and making the match. See ensureMatch.
 */
const likeMember = asyncHandler(async (req, res) => {
  const target = await resolveTarget(req.user, req.params.userId);

  // If a complement was requested via like endpoint, route to complementMember
  const isComplementRequested = Boolean(
    req.body.isComplement ||
    req.body.action === "complement" ||
    req.body.complementText ||
    (req.body.text && String(req.body.text).trim())
  );

  if (isComplementRequested) {
    return complementMember(req, res);
  }

  const entitlements = await getEntitlements(req.user._id);

  // Looked up before the counter is spent, so a repeat tap on somebody they
  // already liked never costs them one of the day's likes.
  let alreadyLiked = Boolean(
    await Like.exists({ fromUserId: req.user._id, toUserId: target._id })
  );

  const usedToday = await Like.countDocuments({
    fromUserId: req.user._id,
    createdAt: { $gte: startOfToday() },
  });

  if (!alreadyLiked) {
    if (usedToday >= entitlements.maxLikesPerDay) {
      throw new ApiError(
        403,
        `You have used all ${entitlements.maxLikesPerDay} likes for today. Upgrade for more.`
      );
    }

    try {
      await Like.create({ fromUserId: req.user._id, toUserId: target._id });
    } catch (err) {
      // Two taps in flight at once. The index is what actually prevents the
      // duplicate; this just turns it back into the ordinary case.
      if (err?.code !== 11000) throw err;
      alreadyLiked = true;
    }
  }

  const reciprocal = await Like.findOne({
    fromUserId: target._id,
    toUserId: req.user._id,
    status: { $ne: "withdrawn" },
  }).lean();

  if (reciprocal) {
    const { match, conversation } = await ensureMatch(req.user._id, target._id);

    await announceMatch({
      match,
      conversation,
      names: {
        [String(req.user._id)]: req.user.fullName,
        [String(target._id)]: target.fullName,
      },
    });

    return res.status(200).json(
      new ApiResponse(
        200,
        {
          matched: true,
          isMatch: true,
          isFriend: true,
          matchId: match._id,
          conversationId: conversation._id,
        },
        `You and ${target.fullName} liked each other`
      )
    );
  }

  if (!alreadyLiked) {
    await notify({
      userId: target._id,
      type: "like_received",
      title: "Someone is interested",
      body: `${req.user.fullName} liked your profile`,
      data: { userId: req.user._id },
    });
  }

  return res
    .status(alreadyLiked ? 200 : 201)
    .json(
      new ApiResponse(
        alreadyLiked ? 200 : 201,
        {
          matched: false,
          isMatch: false,
          isFriend: false,
          remaining: Math.max(0, entitlements.maxLikesPerDay - usedToday - 1),
        },
        alreadyLiked ? "Already liked" : "Liked"
      )
    );
});

/**
 * POST /api/v1/likes/complement/:userId
 * POST /api/v1/likes/complement-back/:userId
 * POST /api/v1/likes/:userId/complement
 *
 * Send a complement to a member or complement back someone who complemented you.
 * If reciprocal like exists (both members like each other):
 *   -> Mutual match formed! (isMatch: true, isFriend: true, matchId, conversationId)
 * If reciprocal like does not exist:
 *   -> Stored as pending compliment (isMatch: false, isFriend: false)
 *   "those people with not friend untill they like both"
 */
const complementMember = asyncHandler(async (req, res) => {
  const targetId = req.params.userId || req.body.targetUserId || req.body.userId;
  const target = await resolveTarget(req.user, targetId);

  const complementText = (
    req.body.complementText ||
    req.body.text ||
    req.body.message ||
    req.body.content ||
    ""
  ).trim();

  if (!complementText) {
    throw new ApiError(400, "Complement text is required");
  }

  const entitlements = await getEntitlements(req.user._id);

  const today = startOfToday();
  const alreadyLiked = Boolean(
    await Like.exists({ fromUserId: req.user._id, toUserId: target._id })
  );

  const usedToday = await Like.countDocuments({
    fromUserId: req.user._id,
    createdAt: { $gte: today },
  });

  if (!alreadyLiked && usedToday >= entitlements.maxLikesPerDay) {
    throw new ApiError(
      403,
      `You have used all ${entitlements.maxLikesPerDay} interactions for today. Upgrade for more.`
    );
  }

  // 1. Save or update Like with isComplement: true & complementText
  const like = await Like.findOneAndUpdate(
    { fromUserId: req.user._id, toUserId: target._id },
    {
      $set: {
        isComplement: true,
        complementText,
        status: "pending",
      },
      $setOnInsert: {
        fromUserId: req.user._id,
        toUserId: target._id,
      },
    },
    { upsert: true, new: true }
  );

  // 2. Check reciprocal like (did target like or complement me?)
  const reciprocal = await Like.findOne({
    fromUserId: target._id,
    toUserId: req.user._id,
    status: { $ne: "withdrawn" },
  }).lean();

  let match = null;
  let conversation = null;
  let isMatch = false;
  let isFriend = false;

  // "those people with not friend untill they like both"
  if (reciprocal) {
    const matchRes = await ensureMatch(req.user._id, target._id);
    match = matchRes.match;
    conversation = matchRes.conversation;
    isMatch = true;
    isFriend = true;

    await announceMatch({
      match,
      conversation,
      names: {
        [String(req.user._id)]: req.user.fullName,
        [String(target._id)]: target.fullName,
      },
    });
  }

  // Find or open conversation thread to hold the compliment message
  if (!conversation) {
    conversation = await Conversation.findOne({
      participants: { $all: [req.user._id, target._id], $size: 2 },
    });
    if (!conversation) {
      const convData = {
        participants: [req.user._id, target._id],
      };
      if (match?._id) {
        convData.matchId = match._id;
      }
      conversation = await Conversation.create(convData);
    }
  }

  // Save compliment message in the conversation thread
  const msg = await Message.create({
    conversationId: conversation._id,
    senderId: req.user._id,
    receiverId: target._id,
    messageType: "text",
    text: complementText,
  });

  await Conversation.updateOne(
    { _id: conversation._id },
    {
      $set: {
        lastMessageAt: msg.createdAt,
        lastMessagePreview: `💌 Compliment: ${complementText}`,
        lastMessageSender: req.user._id,
      },
      $inc: { [`unread.${target._id}`]: 1 },
      $pull: { archivedBy: target._id },
    }
  );

  // Realtime socket notifications
  const complimentPayload = {
    fromUserId: req.user._id,
    toUserId: target._id,
    sender: {
      _id: req.user._id,
      fullName: req.user.fullName,
      gender: req.user.gender,
    },
    complementText,
    conversationId: conversation._id,
    message: msg,
    isMatch,
    isFriend,
    createdAt: msg.createdAt,
  };

  emitToUser(target._id, "compliment:new", complimentPayload);
  emitToUser(target._id, "complement_received", complimentPayload);
  if (msg) {
    emitToUser(target._id, "message:new", msg);
  }

  await notify({
    userId: target._id,
    type: "complement_received",
    title: req.user.fullName,
    body: complementText,
    data: {
      userId: req.user._id,
      likeId: like._id,
      conversationId: conversation._id,
      messageId: msg._id,
      isMatch,
    },
  });

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        targetUserId: target._id,
        isComplement: true,
        complementText,
        isMatch,
        isFriend,
        matchId: match?._id || null,
        conversationId: conversation._id,
        message: msg,
      },
      isMatch
        ? `🎉 You and ${target.fullName} liked each other! You are now matched and can message.`
        : `Compliment sent to ${target.fullName}`
    )
  );
});

/**
 * DELETE /api/v1/likes/:userId - take it back.
 *
 * Only while it is still pending. Withdrawing a like that already became a
 * match would leave a conversation with no match behind it; unmatching is the
 * endpoint for that, and it says so.
 */
const unlikeMember = asyncHandler(async (req, res) => {
  const like = await Like.findOne({
    fromUserId: req.user._id,
    toUserId: req.params.userId,
  });

  if (!like) throw new ApiError(404, "You have not liked them");

  if (like.status === "matched") {
    throw new ApiError(409, "You are matched - unmatch instead");
  }

  await like.deleteOne();

  return res.status(200).json(new ApiResponse(200, null, "Like withdrawn"));
});

/**
 * GET /api/v1/likes
 * GET /api/v1/likes/like-list
 *
 * Unified Like List controller supporting tab navigation:
 * Supports req.query:
 * - liked: ?liked=true / ?tab=liked / ?type=liked (default: who liked me, or who I liked if type=sent)
 * - passed: ?passed=true / ?tab=passed / ?type=passed (who I passed on)
 * - complement: ?complement=true / ?tab=complement / ?type=complement (who sent compliments)
 */
const getLikeList = asyncHandler(async (req, res) => {
  const isPassed =
    req.query.passed === "true" ||
    req.query.passed === "" ||
    req.query.passed === "1" ||
    req.query.passed === true ||
    req.query.tab === "passed" ||
    req.query.type === "passed" ||
    req.query.filter === "passed";

  if (isPassed) {
    return getPassedMembers(req, res);
  }

  const isComplement =
    req.query.complement === "true" ||
    req.query.complement === "" ||
    req.query.complement === "1" ||
    req.query.complement === true ||
    req.query.tab === "complement" ||
    req.query.tab === "complements" ||
    req.query.type === "complement" ||
    req.query.type === "complements" ||
    req.query.filter === "complement" ||
    req.query.filter === "complements";

  if (isComplement) {
    req.query.complement = "true";
  }

  const type = String(req.query.type || "").toLowerCase();
  const direction = String(req.query.direction || "").toLowerCase();
  if (type === "sent" || direction === "sent") {
    return getLikesSent(req, res);
  }

  return getWhoLikedMe(req, res);
});

/**
 * GET /api/v1/likes/who-liked-me
 * (Also available at GET /api/v1/likes/received, GET /api/v1/likes, and GET /api/v1/likes/like-list)
 *
 * Who Liked Me Controller:
 * Retrieves profiles and like details of members who liked the current user.
 * Adds `complement: true`, `isComplement: true`, `complemented: true`, `complementText`,
 * and `tag: "Complement"` when a member sent a complement/compliment.
 * Excludes blocked members and withdrawn likes.
 */
const getWhoLikedMe = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination(req.query);

  const blockedUserIds = await getBlockedUserIds(req.user._id);
  const statusFilter = req.query.status
    ? req.query.status
    : { $ne: "withdrawn" };

  const filter = {
    toUserId: req.user._id,
    status: statusFilter,
    ...(blockedUserIds.length > 0 ? { fromUserId: { $nin: blockedUserIds } } : {}),
  };

  const isComplementOnly =
    req.query.complement === "true" ||
    req.query.complement === "" ||
    req.query.complement === "1" ||
    req.query.complement === true ||
    req.query.type === "complement" ||
    req.query.type === "compliment" ||
    req.query.type === "complements" ||
    req.query.type === "compliments" ||
    req.query.tab === "complement" ||
    req.query.tab === "compliment" ||
    req.query.tab === "complements" ||
    req.query.tab === "compliments" ||
    req.query.filter === "complement" ||
    req.query.filter === "compliment" ||
    req.query.isComplement === "true" ||
    req.query.isCompliment === "true";

  if (isComplementOnly) {
    filter.isComplement = true;
  }

  const totalCount = await Like.countDocuments(filter);

  const likes = await Like.find(filter)
    .sort({ createdAt: -1 })
    .skip(skip)
    .limit(limit)
    .populate("fromUserId", "fullName isVerified lastActiveAt gender")
    .lean();

  const senderUserIds = likes.map((l) => l.fromUserId?._id).filter(Boolean);
  const profiles = await Profile.find({ userId: { $in: senderUserIds } }).lean();
  const cards = await toCards(profiles);
  const cardMap = new Map(cards.map((c) => [String(c.userId), c]));
  const likeMap = new Map(likes.map((l) => [String(l.fromUserId?._id), l]));

  // Check viewer's reciprocal likes & active matches with these senders
  const [myLikesToThem, activeMatches] = await Promise.all([
    Like.find({
      fromUserId: req.user._id,
      toUserId: { $in: senderUserIds },
      status: { $ne: "withdrawn" },
    }).lean(),
    Match.find({
      users: req.user._id,
      status: "active",
    }).lean(),
  ]);

  const myLikeMap = new Map(myLikesToThem.map((l) => [String(l.toUserId), l]));
  const matchedPartnerIdSet = new Set(
    activeMatches
      .flatMap((m) => m.users.map(String))
      .filter((id) => id !== String(req.user._id))
  );

  // Attach like & complement metadata directly to profile card objects
  const enrichedProfiles = cards.map((card) => {
    const like = likeMap.get(String(card.userId));
    const isComplement = Boolean(like?.isComplement);
    const complementText = like?.complementText || null;
    const myLike = myLikeMap.get(String(card.userId));
    const hasLikedBack = Boolean(myLike);
    const hasComplementedBack = Boolean(myLike?.isComplement);
    const isMatch = matchedPartnerIdSet.has(String(card.userId));
    // "those people with not friend untill they like both"
    const isFriend = isMatch;

    return {
      ...card,
      likeId: like?._id || null,
      likedAt: like?.createdAt || null,
      likeStatus: like?.status || "pending",
      complement: isComplement,
      isComplement,
      complemented: isComplement,
      complementText,
      tag: isComplement ? "Complement" : "Like",
      isFriend,
      isMatch,
      hasLikedBack,
      hasComplementedBack,
      canLikeBack: !hasLikedBack,
      canComplementBack: !hasComplementedBack,
      action: {
        complement: isComplement,
        complementText,
        like: true,
        passed: false,
        isFriend,
        isMatch,
        hasLikedBack,
        hasComplementedBack,
        canLikeBack: !hasLikedBack,
        canComplementBack: !hasComplementedBack,
      },
    };
  });

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        profiles: enrichedProfiles,
        complements: isComplementOnly ? enrichedProfiles : undefined,
        pagination: buildPaginationMeta({ page, limit, totalCount }),
        totalCount,
        tag: isComplementOnly ? "Complement" : "Who Liked You",
      },
      isComplementOnly ? "People who sent you compliments" : "People who liked you"
    )
  );
});

const getLikesReceived = getWhoLikedMe;
const getMyComplements = asyncHandler(async (req, res, next) => {
  req.query.complement = "true";
  return getWhoLikedMe(req, res, next);
});

/** GET /api/v1/likes/sent */
const getLikesSent = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination(req.query);

  const statusFilter = req.query.status
    ? req.query.status
    : { $ne: "withdrawn" };

  const filter = { fromUserId: req.user._id, status: statusFilter };

  const isComplementOnly =
    req.query.complement === "true" ||
    req.query.complement === "" ||
    req.query.complement === "1" ||
    req.query.complement === true ||
    req.query.type === "complement" ||
    req.query.type === "compliment" ||
    req.query.type === "complements" ||
    req.query.type === "compliments" ||
    req.query.tab === "complement" ||
    req.query.tab === "compliment" ||
    req.query.tab === "complements" ||
    req.query.tab === "compliments" ||
    req.query.filter === "complement" ||
    req.query.filter === "compliment" ||
    req.query.isComplement === "true" ||
    req.query.isCompliment === "true";

  if (isComplementOnly) {
    filter.isComplement = true;
  }

  const [likes, totalCount] = await Promise.all([
    Like.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate("toUserId", "fullName isVerified lastActiveAt gender")
      .lean(),
    Like.countDocuments(filter),
  ]);

  const recipientIds = likes.map((l) => l.toUserId?._id).filter(Boolean);
  const profiles = await Profile.find({ userId: { $in: recipientIds } }).lean();
  const cards = await toCards(profiles);
  const cardMap = new Map(cards.map((c) => [String(c.userId), c]));
  const likeMap = new Map(likes.map((l) => [String(l.toUserId?._id), l]));

  const enrichedProfiles = cards.map((card) => {
    const like = likeMap.get(String(card.userId));
    const isComplement = Boolean(like?.isComplement);
    const complementText = like?.complementText || null;

    return {
      ...card,
      likeId: like?._id || null,
      likedAt: like?.createdAt || null,
      likeStatus: like?.status || "pending",
      complement: isComplement,
      isComplement,
      complemented: isComplement,
      complementText,
      tag: isComplement ? "Complement" : "Like",
      action: {
        complement: isComplement,
        complementText,
        like: true,
        passed: false,
      },
    };
  });

  const enrichedLikes = likes.map((like) => {
    const isComplement = Boolean(like.isComplement);
    const complementText = like.complementText || null;

    return {
      likeId: like._id,
      likedAt: like.createdAt,
      status: like.status,
      complement: isComplement,
      isComplement,
      complemented: isComplement,
      complementText,
      tag: isComplement ? "Complement" : "Like",
      recipient: like.toUserId,
      profile: cardMap.get(String(like.toUserId?._id)) || null,
      action: {
        complement: isComplement,
        complementText,
        like: true,
        passed: false,
      },
    };
  });

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        profiles: enrichedProfiles,
        likes: enrichedLikes,
        pagination: buildPaginationMeta({ page, limit, totalCount }),
        totalCount,
        tag: isComplementOnly ? "Complement" : "Likes You Sent",
      },
      isComplementOnly ? "Compliments you sent" : "Likes you sent"
    )
  );
});

/** GET /api/v1/likes/compliments-sent or /likes/complements-sent (B-06) */
const getComplimentsSent = asyncHandler(async (req, res, next) => {
  req.query.complement = "true";
  return getLikesSent(req, res, next);
});

/**
 * GET /api/v1/favorites or /favourites (B-06)
 * List all favorited profiles for the current user
 */
const listFavorites = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination(req.query);

  const filter = { userId: req.user._id };

  const [favs, totalCount] = await Promise.all([
    Favorite.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate("favoritedUserId", "fullName isVerified lastActiveAt gender")
      .lean(),
    Favorite.countDocuments(filter),
  ]);

  const favoritedIds = favs.map((f) => f.favoritedUserId?._id || f.favoritedUserId).filter(Boolean);
  const profiles = await Profile.find({ userId: { $in: favoritedIds } }).lean();
  const cards = await toCards(profiles);
  const favMap = new Map(favs.map((f) => [String(f.favoritedUserId?._id || f.favoritedUserId), f]));

  const enrichedProfiles = cards.map((card) => {
    const fav = favMap.get(String(card.userId));
    return {
      ...card,
      favoriteId: fav?._id || null,
      favoritedAt: fav?.createdAt || null,
      isFavorited: true,
      tag: "Favorite",
    };
  });

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        profiles: enrichedProfiles,
        pagination: buildPaginationMeta({ page, limit, totalCount }),
        totalCount,
      },
      "Favorites retrieved successfully"
    )
  );
});

/**
 * POST /api/v1/favorites/:userId or /favourites/:userId (B-06)
 * Add a profile to favorites
 */
const addFavorite = asyncHandler(async (req, res) => {
  const target = await resolveTarget(req.user, req.params.userId, { requirePublished: false });

  const fav = await Favorite.findOneAndUpdate(
    { userId: req.user._id, favoritedUserId: target._id },
    { $setOnInsert: { userId: req.user._id, favoritedUserId: target._id } },
    { upsert: true, new: true }
  );

  return res.status(201).json(
    new ApiResponse(
      201,
      { isFavorited: true, targetUserId: target._id, favoriteId: fav._id },
      "Profile added to favorites"
    )
  );
});

/**
 * DELETE /api/v1/favorites/:userId or /favourites/:userId (B-06)
 * Remove a profile from favorites
 */
const removeFavorite = asyncHandler(async (req, res) => {
  const targetUserId = req.params.userId;
  await Favorite.deleteOne({ userId: req.user._id, favoritedUserId: targetUserId });

  return res.status(200).json(
    new ApiResponse(
      200,
      { isFavorited: false, targetUserId },
      "Profile removed from favorites"
    )
  );
});

/**
 * GET /api/v1/favorites/check/:userId or /favourites/check/:userId (B-06)
 * Check if a profile is favorited
 */
const checkFavorite = asyncHandler(async (req, res) => {
  const targetUserId = req.params.userId;
  const isFavorited = Boolean(await Favorite.exists({ userId: req.user._id, favoritedUserId: targetUserId }));

  return res.status(200).json(
    new ApiResponse(
      200,
      { isFavorited, targetUserId },
      isFavorited ? "Profile is favorited" : "Profile is not favorited"
    )
  );
});

/**
 * GET /api/v1/matches
 * GET /api/v1/matches/my-matches
 *
 * Retrieves all mutual matches where Person A and Person B liked each other.
 * If Person A liked Person B and Person B liked Person A, both are guaranteed to be matches.
 * Enriches each match with:
 * - Partner's user profile & profile card (photos, age, dateOfBirth, city, etc.)
 * - Linked Conversation ID and conversation details so both users can immediately message each other.
 * - Returns `matches` only (no extra top-level `profiles` array).
 */
const getMatches = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination(req.query);
  const userId = req.user._id;

  // Auto-sync: If Person A liked Person B and Person B liked Person A, ensure they are actively matched
  const myLikes = await Like.find({
    fromUserId: userId,
    status: { $ne: "withdrawn" },
  })
    .select("toUserId")
    .lean();

  if (myLikes.length > 0) {
    const targetUserIds = myLikes.map((l) => l.toUserId).filter(Boolean);
    const reciprocalLikes = await Like.find({
      fromUserId: { $in: targetUserIds },
      toUserId: userId,
      status: { $ne: "withdrawn" },
    })
      .select("fromUserId")
      .lean();

    for (const r of reciprocalLikes) {
      await ensureMatch(userId, r.fromUserId);
    }
  }

  const statusFilter = req.query.status || "active";
  const filter = {
    $or: [{ users: userId }, { userA: userId }, { userB: userId }],
    status: statusFilter,
  };

  const [matches, totalCount] = await Promise.all([
    Match.find(filter)
      .sort({ matchedAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate("users", "fullName isVerified lastActiveAt gender")
      .populate("userA", "fullName isVerified lastActiveAt gender")
      .populate("userB", "fullName isVerified lastActiveAt gender")
      .lean(),
    Match.countDocuments(filter),
  ]);

  const partnerUserIds = matches
    .map((m) => {
      const partner =
        m.users?.find((u) => String(u._id || u) !== String(userId)) ||
        (String(m.userA?._id || m.userA) !== String(userId) ? m.userA : m.userB);
      return partner?._id || partner;
    })
    .filter(Boolean);

  const [partnerProfiles, conversations, blockedIds] = await Promise.all([
    Profile.find({ userId: { $in: partnerUserIds } }).lean(),
    Conversation.find({
      $or: [
        { matchId: { $in: matches.map((m) => m._id) } },
        { participants: userId },
      ],
    }).lean(),
    getBlockedUserIds(userId),
  ]);

  const blockedSet = new Set(blockedIds.map(String));
  const cards = await toCards(partnerProfiles);
  const cardMap = new Map(cards.map((c) => [String(c.userId), c]));

  const convByMatchId = new Map(
    conversations.filter((c) => c.matchId).map((c) => [String(c.matchId), c])
  );
  const convByPartnerId = new Map();
  for (const c of conversations) {
    const other = c.participants?.find((p) => String(p) !== String(userId));
    if (other && !convByPartnerId.has(String(other))) {
      convByPartnerId.set(String(other), c);
    }
  }

  // Ensure each match has an active linked conversation for immediate messaging
  for (const match of matches) {
    const partner =
      match.users?.find((u) => String(u._id || u) !== String(userId)) ||
      (String(match.userA?._id || match.userA) !== String(userId) ? match.userA : match.userB);
    const partnerId = String(partner?._id || partner);
    let conv = convByMatchId.get(String(match._id)) || convByPartnerId.get(partnerId);

    if (!conv) {
      conv = await Conversation.create({
        matchId: match._id,
        participants: [userId, partnerId],
      });
      await Match.updateOne({ _id: match._id }, { $set: { conversationId: conv._id } });
      const convObj = conv.toObject ? conv.toObject() : conv;
      convByMatchId.set(String(match._id), convObj);
      convByPartnerId.set(partnerId, convObj);
    } else if (!match.conversationId || String(match.conversationId) !== String(conv._id)) {
      await Match.updateOne({ _id: match._id }, { $set: { conversationId: conv._id } });
      match.conversationId = conv._id;
    }
  }

  const enrichedMatches = matches.map((match) => {
    const partner =
      match.users?.find((u) => String(u._id || u) !== String(userId)) ||
      (String(match.userA?._id || match.userA) !== String(userId) ? match.userA : match.userB) ||
      null;
    const partnerId = String(partner?._id || partner);
    const profileCard = cardMap.get(partnerId) || null;
    const conv = convByMatchId.get(String(match._id)) || convByPartnerId.get(partnerId) || null;
    const conversationId = conv?._id || match.conversationId || null;

    return {
      _id: match._id,
      matchId: match._id,
      users: match.users,
      status: match.status,
      matchedAt: match.matchedAt,
      createdAt: match.createdAt,
      updatedAt: match.updatedAt,
      partner: partner
        ? {
            ...partner,
            isOnline: isUserOnline(partner._id || partner),
            lastActiveAt: partner.lastActiveAt || null,
          }
        : null,
      profile: profileCard,
      conversationId,
      conversation: conv
        ? {
          _id: conv._id,
          lastMessageAt: conv.lastMessageAt || null,
          lastMessagePreview: conv.lastMessagePreview || null,
          lastMessageSender: conv.lastMessageSender || null,
          unreadCount: conv.unread?.[String(userId)] || 0,
        }
        : null,
      canMessage: match.status === "active" && !blockedSet.has(partnerId),
      isMatch: match.status === "active",
      isFriend: match.status === "active",
      type: match.type || (partner?.gender && req.user?.gender && partner.gender === req.user.gender ? "friend" : "marriage"),
      matchType: match.matchType || match.type || (partner?.gender && req.user?.gender && partner.gender === req.user.gender ? "friend" : "marriage"),
    };
  });

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        matches: enrichedMatches,
        pagination: buildPaginationMeta({ page, limit, totalCount }),
        totalCount,
      },
      "Your matches"
    )
  );
});

const getMyMatches = getMatches;

/**
 * DELETE /api/v1/matches/:id
 *
 * The row stays. Deleting it would take the conversation's anchor with it and
 * leave the other side with a thread that points at nothing - and unmatchedBy
 * is the field that lets them be told it was not their doing.
 */
const unmatch = asyncHandler(async (req, res) => {
  const match = await Match.findOne({ _id: req.params.id, users: req.user._id });

  if (!match) throw new ApiError(404, "Match not found");
  if (match.status !== "active") {
    return res.status(200).json(new ApiResponse(200, null, "Already unmatched"));
  }

  match.status = "unmatched";
  match.unmatchedBy = req.user._id;
  match.unmatchedAt = new Date();
  await match.save();

  const other = match.users.find(
    (user) => String(user) !== String(req.user._id)
  );

  emitToUser(other, "match:ended", { matchId: match._id });

  // Realtime notification to close the composer immediately
  const conversation = await Conversation.findOne({
    $or: [
      { matchId: match._id },
      { participants: { $all: match.users, $size: 2 } },
    ],
  });
  if (conversation) {
    const updatePayload = {
      conversationId: conversation._id,
      canMessage: false,
      blockedBy: null,
    };
    emitToUser(req.user._id, "conversation:updated", updatePayload);
    emitToUser(other, "conversation:updated", updatePayload);
  }

  return res.status(200).json(new ApiResponse(200, null, "Unmatched"));
});

/**
 * POST /api/v1/blocks/:userId
 *
 * Blocking ends an active match in the same breath. A block that leaves the
 * conversation open is not a block, and the member who pressed it will not go
 * looking for a second button.
 *
 * Order, with no transaction to lean on:
 *   1. the block   - the consequential act, idempotent under a unique index
 *   2. the unmatch - if step 1 failed we never get here, and a block with a
 *                    live match is recoverable by pressing it again
 */
const blockMember = asyncHandler(async (req, res) => {
  const targetId = req.params.userId || req.body?.targetUserId || req.body?.userId || req.body?.blockedUserId;
  if (!targetId) {
    throw new ApiError(400, "Target user ID is required");
  }

  const target = await resolveTarget(req.user, targetId, {
    requirePublished: false,
    allowBlocked: true,
  });

  await Block.updateOne(
    { blockerId: req.user._id, blockedUserId: target._id },
    { $set: { reason: req.body?.reason } },
    { upsert: true }
  );

  await Match.updateOne(
    { users: { $all: [req.user._id, target._id] }, status: "active" },
    {
      $set: {
        status: "unmatched",
        unmatchedBy: req.user._id,
        unmatchedAt: new Date(),
      },
    }
  );

  // Realtime notification to close composer immediately
  const blockConvo = await Conversation.findOne({
    participants: { $all: [req.user._id, target._id], $size: 2 },
  });
  if (blockConvo) {
    emitToUser(req.user._id, "conversation:updated", {
      conversationId: blockConvo._id,
      canMessage: false,
      blockedBy: "me",
    });
    emitToUser(target._id, "conversation:updated", {
      conversationId: blockConvo._id,
      canMessage: false,
      blockedBy: "them",
    });
  }

  return res
    .status(200)
    .json(new ApiResponse(200, { blockedUserId: target._id }, `${target.fullName} is blocked`));
});

/** DELETE /api/v1/blocks/:userId - unblocking does not restore the match. */
const unblockMember = asyncHandler(async (req, res) => {
  const targetId = req.params.userId || req.body?.targetUserId || req.body?.userId || req.body?.blockedUserId;
  if (!targetId) {
    throw new ApiError(400, "Target user ID is required");
  }

  const removed = await Block.findOneAndDelete({
    blockerId: req.user._id,
    blockedUserId: targetId,
  });

  if (!removed) throw new ApiError(404, "They are not blocked");

  const unblockConvo = await Conversation.findOne({
    participants: { $all: [req.user._id, targetId], $size: 2 },
  });
  if (unblockConvo) {
    const activeMatch = await Match.findOne({
      users: { $all: [req.user._id, targetId] },
      status: "active",
    });
    const canMsg = Boolean(activeMatch);
    emitToUser(req.user._id, "conversation:updated", {
      conversationId: unblockConvo._id,
      canMessage: canMsg,
      blockedBy: null,
    });
    emitToUser(targetId, "conversation:updated", {
      conversationId: unblockConvo._id,
      canMessage: canMsg,
      blockedBy: null,
    });
  }

  return res.status(200).json(new ApiResponse(200, null, "Unblocked"));
});

/** GET /api/v1/blocks - only the ones this member made, never who blocked them. */
const getBlocks = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination(req.query);
  const filter = { blockerId: req.user._id };

  const [blocks, totalCount] = await Promise.all([
    Block.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate("blockedUserId", "fullName isVerified gender")
      .lean(),
    Block.countDocuments(filter),
  ]);

  const blockedIds = blocks
    .map((b) => b.blockedUserId?._id || b.blockedUserId)
    .filter(Boolean);

  const [photos, profiles] = await Promise.all([
    ProfilePhoto.find({ userId: { $in: blockedIds }, isApproved: true })
      .select("userId url isPrimary")
      .lean(),
    Profile.find({ userId: { $in: blockedIds } })
      .select("userId images")
      .lean(),
  ]);

  const photoMap = new Map();
  for (const p of photos) {
    if (p.isPrimary || !photoMap.has(String(p.userId))) {
      photoMap.set(String(p.userId), p.url);
    }
  }
  const profileMap = new Map(profiles.map((p) => [String(p.userId), p]));

  const enriched = blocks.map((b) => {
    const userObj =
      b.blockedUserId && typeof b.blockedUserId === "object"
        ? b.blockedUserId
        : { _id: b.blockedUserId };
    const uid = String(userObj._id);
    const photoUrl = photoMap.get(uid) || profileMap.get(uid)?.images?.[0] || null;
    const target = {
      _id: userObj._id,
      fullName: userObj.fullName || "Member",
      gender: userObj.gender || null,
      isVerified: Boolean(userObj.isVerified),
      photoUrl,
    };
    return {
      ...b,
      blockedUserId: target,
      blockedUser: target, // alias
      user: target,        // alias
      target,              // alias
    };
  });

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        { blocks: enriched, pagination: buildPaginationMeta({ page, limit, totalCount }) },
        "People you blocked"
      )
    );
});

/**
 * POST /api/v1/reports
 *
 * Feeds the moderation queue the admin panel already reads. The duplicate guard
 * is the partial unique index, so a member who taps twice gets told once rather
 * than filing two.
 */
const createReport = asyncHandler(async (req, res) => {
  const { reportedUserId, targetUserId, userId, targetType, targetId: rawTargetId, postId, commentId, reason, description } = req.body || {};

  let finalTargetType = targetType || "user";
  let finalTargetId = rawTargetId || null;

  if (finalTargetType === "post" || postId) {
    finalTargetType = "post";
    finalTargetId = rawTargetId || postId;
  } else if (finalTargetType === "comment" || commentId) {
    finalTargetType = "comment";
    finalTargetId = rawTargetId || commentId;
  } else {
    finalTargetType = finalTargetType === "feedUser" ? "feedUser" : "user";
  }

  // Validate reason per targetType (BE-20)
  let allowedReasons = USER_REPORT_REASONS;
  if (finalTargetType === "post") allowedReasons = POST_REPORT_REASONS;
  if (finalTargetType === "comment") allowedReasons = COMMENT_REPORT_REASONS;

  if (!allowedReasons.includes(reason)) {
    throw new ApiError(
      400,
      `Reason must be one of: ${allowedReasons.join(", ")} for targetType '${finalTargetType}'`,
      [],
      "INVALID_REPORT_REASON"
    );
  }

  if (description && description.length > 1000) {
    throw new ApiError(400, "Description cannot exceed 1000 characters", [], "DESCRIPTION_TOO_LONG");
  }

  let finalReportedUserId = null;

  if (finalTargetType === "post") {
    const { FeedPost } = await import("../models/feedPost.model.js");
    const post = await FeedPost.findById(finalTargetId);
    if (!post) throw new ApiError(404, "Post not found", [], "POST_NOT_FOUND");
    finalReportedUserId = post.authorId;
    post.reportCount = (post.reportCount || 0) + 1;
    if (post.reportCount >= 5) {
      post.isAutoHidden = true;
    }
    await post.save();
  } else if (finalTargetType === "comment") {
    const { FeedComment } = await import("../models/feedComment.model.js");
    const comment = await FeedComment.findById(finalTargetId);
    if (!comment) throw new ApiError(404, "Comment not found", [], "COMMENT_NOT_FOUND");
    finalReportedUserId = comment.authorId;
    comment.reportCount = (comment.reportCount || 0) + 1;
    await comment.save();
  } else {
    const userTargetId = reportedUserId || targetUserId || userId || rawTargetId;
    if (!userTargetId) {
      throw new ApiError(400, "Target user ID is required (reportedUserId or targetUserId)");
    }
    const target = await resolveTarget(req.user, userTargetId, {
      requirePublished: false,
      allowBlocked: true,
    });
    finalReportedUserId = target._id;
  }

  try {
    const report = await Report.create({
      reporterId: req.user._id,
      reportedUserId: finalReportedUserId,
      targetType: finalTargetType,
      targetId: finalTargetId,
      reason,
      description,
    });

    return res
      .status(201)
      .json(new ApiResponse(201, report, "Reported - a moderator will look at it"));
  } catch (err) {
    if (err?.code === 11000) {
      throw new ApiError(409, "You already have an open report about them", [], "DUPLICATE_REPORT");
    }
    throw err;
  }
});

/**
 * GET /api/v1/reports/reasons?targetType=post|comment|feedUser
 * Returns valid report reasons and human-readable labels for the target type (BE-20)
 */
const getReportReasons = asyncHandler(async (req, res) => {
  const targetType = req.query.targetType || "user";
  let reasonsList = USER_REPORT_REASONS;
  if (targetType === "post") reasonsList = POST_REPORT_REASONS;
  if (targetType === "comment") reasonsList = COMMENT_REPORT_REASONS;

  const reasons = reasonsList.map((val) => ({
    value: val,
    label: REPORT_REASON_LABELS[val] || val,
  }));

  return res.status(200).json(
    new ApiResponse(200, { targetType, reasons }, "Report reasons")
  );
});

/** GET /api/v1/reports/mine */
const getMyReports = asyncHandler(async (req, res) => {
  const reports = await Report.find({ reporterId: req.user._id })
    .sort({ createdAt: -1 })
    .select("-reviewedBy")
    .populate("reportedUserId", "fullName")
    .lean();

  return res.status(200).json(new ApiResponse(200, reports, "Reports you filed"));
});

/** GET /api/v1/matches/:id/conversation - the thread behind a match. */
const getMatchConversation = asyncHandler(async (req, res) => {
  const match = await Match.findOne({ _id: req.params.id, users: req.user._id });
  if (!match) throw new ApiError(404, "Match not found");

  const conversation = await Conversation.findOne({ matchId: match._id });
  if (!conversation) throw new ApiError(404, "No conversation yet");

  return res.status(200).json(new ApiResponse(200, conversation, "Conversation"));
});

/** POST /api/v1/passes/:userId - Pass on a member */
const passMember = asyncHandler(async (req, res) => {
  const { userId } = req.params;
  const passerId = req.user._id;

  if (String(userId) === String(passerId)) {
    throw new ApiError(400, "You cannot pass on yourself");
  }

  await Pass.updateOne(
    { passerId, passedUserId: userId },
    { $set: { passerId, passedUserId: userId } },
    { upsert: true }
  );

  return res.status(200).json(new ApiResponse(200, null, "Member passed"));
});

/** DELETE /api/v1/passes/:userId - Undo pass on a member */
const unpassMember = asyncHandler(async (req, res) => {
  const { userId } = req.params;
  const passerId = req.user._id;

  await Pass.deleteOne({ passerId, passedUserId: userId });

  return res.status(200).json(new ApiResponse(200, null, "Pass removed"));
});

/** GET /api/v1/passes - List members you passed on (without condition) */
const getPassedMembers = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination(req.query);

  const blockedUserIds = await getBlockedUserIds(req.user._id);
  const filter = {
    passerId: req.user._id,
    ...(blockedUserIds.length > 0 ? { passedUserId: { $nin: blockedUserIds } } : {}),
  };

  const [passes, totalCount] = await Promise.all([
    Pass.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate("passedUserId", "fullName isVerified lastActiveAt gender")
      .lean(),
    Pass.countDocuments(filter),
  ]);

  const passedIds = passes.map((p) => p.passedUserId?._id).filter(Boolean);
  const profiles = await Profile.find({ userId: { $in: passedIds } }).lean();
  const cards = await toCards(profiles);
  const cardMap = new Map(cards.map((c) => [String(c.userId), c]));
  const passMap = new Map(
    passes.map((p) => [String(p.passedUserId?._id || p.passedUserId), p])
  );

  const enrichedProfiles = cards.map((card) => {
    const pass = passMap.get(String(card.userId));
    return {
      ...card,
      passId: pass?._id || null,
      passedAt: pass?.createdAt || null,
      complement: false,
      isComplement: false,
      complemented: false,
      complementText: null,
      tag: "Passed",
      action: {
        complement: false,
        complementText: null,
        like: false,
        passed: true,
      },
    };
  });

  const enrichedPasses = passes.map((pass) => {
    const pUserId = String(pass.passedUserId?._id || pass.passedUserId);
    return {
      passId: pass._id,
      passedAt: pass.createdAt,
      user: pass.passedUserId,
      profile: cardMap.get(pUserId) || null,
      tag: "Passed",
      action: {
        complement: false,
        complementText: null,
        like: false,
        passed: true,
      },
    };
  });

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        profiles: enrichedProfiles,
        passes: enrichedPasses,
        pagination: buildPaginationMeta({ page, limit, totalCount }),
        totalCount,
        tag: "Passed",
      },
      "Passed members"
    )
  );
});

export {
  likeMember,
  unlikeMember,
  complementMember,
  getMyComplements,
  getLikeList,
  getWhoLikedMe,
  getLikesReceived,
  getLikesSent,
  getComplimentsSent,
  listFavorites,
  addFavorite,
  removeFavorite,
  checkFavorite,
  getMatches,
  getMyMatches,
  unmatch,
  getMatchConversation,
  blockMember,
  unblockMember,
  getBlocks,
  createReport,
  getReportReasons,
  getMyReports,
  passMember,
  unpassMember,
  getPassedMembers,
  startOfToday,
};
