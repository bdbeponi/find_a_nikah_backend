import mongoose from "mongoose";
import { asyncHandler } from "../utils/asyncHandler.js";
import { ApiError } from "../utils/apiError.js";
import { ApiResponse } from "../utils/apiResponse.js";
import { User } from "../models/user.model.js";
import { Profile } from "../models/profile.model.js";
import { FeedTopic } from "../models/feedTopic.model.js";
import { FeedPost } from "../models/feedPost.model.js";
import { ADMIN_ROLES } from "../constants.js";
import { recordAudit } from "../services/audit.service.js";
import { FeedComment } from "../models/feedComment.model.js";
import { FeedLike } from "../models/feedLike.model.js";
import { Like } from "../models/like.model.js";
import { FeedFollow } from "../models/feedFollow.model.js";
import { FeedMute } from "../models/feedMute.model.js";
import { Match } from "../models/match.model.js";
import { Conversation } from "../models/conversation.model.js";
import { Block } from "../models/block.model.js";
import { isBlockedBetween } from "../services/block.service.js";
import {
  batchFormatAuthors,
  getFeedBlockAndMuteIds,
  formatDisplayName,
  getCountryCode,
  ensureUserHandle,
} from "../services/feed.service.js";

const EDIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const MAX_POST_LENGTH = 5000;
const MAX_COMMENT_LENGTH = 2000;

const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Cache/Map to deduplicate post views within 1 hour per user/session
 */
const recentViews = new Map();

/**
 * Helper to enrich an array of FeedPost documents
 */
const enrichPosts = async (posts, viewerId) => {
  if (!posts || posts.length === 0) return [];

  const authorIds = posts.map((p) => p.authorId);
  const postIds = posts.map((p) => p._id);

  // BE-2: Pre-fetch topic details for any unpopulated topicIds
  const unpopulatedTopicIds = posts
    .filter((p) => !p.topicId?.name)
    .map((p) => p.topicId?._id || p.topicId)
    .filter(Boolean);

  const [authorMap, myLikes, topComments, unpopulatedTopics] = await Promise.all([
    batchFormatAuthors(authorIds, viewerId),
    viewerId
      ? FeedLike.find({
          userId: viewerId,
          targetType: "post",
          targetId: { $in: postIds },
        })
          .select("targetId")
          .lean()
      : [],
    // Get highest liked comment for each post as preview
    FeedComment.find({
      postId: { $in: postIds },
      parentId: null,
      isDeleted: false,
    })
      .sort({ likeCount: -1, createdAt: -1 })
      .lean(),
    unpopulatedTopicIds.length > 0
      ? FeedTopic.find({ _id: { $in: unpopulatedTopicIds } }).select("name slug").lean()
      : [],
  ]);

  const likedSet = new Set(myLikes.map((l) => String(l.targetId)));
  const topicMap = new Map(unpopulatedTopics.map((t) => [String(t._id), t]));

  const topCommentByPost = new Map();
  for (const c of topComments) {
    const pid = String(c.postId);
    if (!topCommentByPost.has(pid)) {
      topCommentByPost.set(pid, c);
    }
  }

  // Pre-fetch top comment authors and comment likes (BE-3)
  const topCommentList = Array.from(topCommentByPost.values());
  const topCommentAuthorIds = topCommentList.map((c) => c.authorId);
  const topCommentIds = topCommentList.map((c) => c._id);

  const [commentAuthorMap, myCommentLikes] = await Promise.all([
    batchFormatAuthors(topCommentAuthorIds, viewerId),
    viewerId && topCommentIds.length > 0
      ? FeedLike.find({
          userId: viewerId,
          targetType: "comment",
          targetId: { $in: topCommentIds },
        })
          .select("targetId")
          .lean()
      : [],
  ]);

  const likedCommentSet = new Set(myCommentLikes.map((l) => String(l.targetId)));

  return posts.map((post) => {
    const pid = String(post._id);
    const author = authorMap.get(String(post.authorId)) || {
      userId: String(post.authorId),
      displayName: "Member",
      handle: "user",
      photoUrl: null,
      photoThumbUrl: null,
      countryCode: "bd",
      isVerified: false,
      isMe: false,
    };

    const topC = topCommentByPost.get(pid);
    let topComment = null;
    if (topC) {
      topComment = {
        id: String(topC._id),
        author: commentAuthorMap.get(String(topC.authorId)) || null,
        body: topC.body,
        likeCount: topC.likeCount || 0,
        replyCount: topC.replyCount || 0,
        likedByMe: likedCommentSet.has(String(topC._id)),
        createdAt: topC.createdAt,
      };
    }

    const topicObj = post.topicId?.name
      ? post.topicId
      : topicMap.get(String(post.topicId?._id || post.topicId));

    return {
      id: pid,
      author,
      topic: {
        id: String(topicObj?._id || post.topicId),
        name: topicObj?.name || "General",
      },
      body: post.body,
      createdAt: post.createdAt,
      editedAt: post.editedAt || null,
      likeCount: post.likeCount || 0,
      commentCount: post.commentCount || 0,
      viewCount: post.viewCount || 0,
      likedByMe: likedSet.has(pid),
      isMine: Boolean(viewerId && String(post.authorId) === String(viewerId)),
      topComment,
    };
  });
};

/**
 * PHASE 0: Identity
 * GET /api/v1/feed/me or GET /api/v1/me/feed-author
 */
export const getMyFeedAuthor = asyncHandler(async (req, res) => {
  const authorMap = await batchFormatAuthors([req.user._id], req.user._id);
  const me = authorMap.get(String(req.user._id));
  return res.status(200).json(new ApiResponse(200, me, "Feed author profile"));
});

/**
 * PHASE 0: Topics list
 * GET /api/v1/feed/topics
 */
export const listTopics = asyncHandler(async (req, res) => {
  const topics = await FeedTopic.find({ isActive: true }).sort({ sortOrder: 1 }).lean();
  const formatted = topics.map((t) => ({
    id: String(t._id),
    name: t.name,
    slug: t.slug,
    description: t.description || null,
    imageUrl: t.imageUrl || null,
    sortOrder: t.sortOrder || 0,
    canPost: Boolean(t.canPost),
  }));
  return res.status(200).json(new ApiResponse(200, formatted, "Feed topics"));
});

/**
 * PHASE 1: Posts list
 * GET /api/v1/feed/posts?mode=forYou|new&topicId=&cursor=&limit=
 */
export const listPosts = asyncHandler(async (req, res) => {
  const mode = req.query.mode === "new" ? "new" : "forYou";
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 20));
  const { blockedIds, mutedIds } = await getFeedBlockAndMuteIds(req.user._id);

  const filter = {
    isDeleted: false,
    isAutoHidden: false,
  };

  const excludedAuthors = [...blockedIds, ...mutedIds];
  if (excludedAuthors.length > 0) {
    filter.authorId = { $nin: excludedAuthors };
  }

  if (req.query.topicId && mongoose.isValidObjectId(req.query.topicId)) {
    filter.topicId = req.query.topicId;
  }

  // Cursor-based pagination on _id
  if (req.query.cursor && mongoose.isValidObjectId(req.query.cursor)) {
    filter._id = { $lt: new mongoose.Types.ObjectId(String(req.query.cursor)) };
  }

  let sort = { _id: -1 };
  if (mode === "forYou") {
    // Engagement recency: prioritize highly engaged recent posts
    sort = { likeCount: -1, commentCount: -1, _id: -1 };
    if (req.query.cursor && mongoose.isValidObjectId(req.query.cursor)) {
      // Fallback for cursor seek in forYou
      filter._id = { $lt: new mongoose.Types.ObjectId(String(req.query.cursor)) };
    }
  }

  const posts = await FeedPost.find(filter)
    .populate("topicId", "name slug")
    .sort(sort)
    .limit(limit + 1)
    .lean();

  const hasMore = posts.length > limit;
  const items = hasMore ? posts.slice(0, limit) : posts;
  const nextCursor = hasMore ? String(items[items.length - 1]._id) : null;

  const enriched = await enrichPosts(items, req.user._id);

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        items: enriched,
        nextCursor,
        hasMore,
      },
      "Feed posts"
    )
  );
});

/**
 * PHASE 1: One post, by id
 * GET /api/v1/feed/posts/:postId
 */
export const getPostById = asyncHandler(async (req, res) => {
  const { postId } = req.params;
  if (!mongoose.isValidObjectId(postId)) {
    throw new ApiError(404, "Post not found", [], "POST_NOT_FOUND");
  }

  const post = await FeedPost.findById(postId)
    .populate("topicId", "name slug")
    .lean();

  if (!post) {
    throw new ApiError(404, "Post not found", [], "POST_NOT_FOUND");
  }

  if (post.isDeleted) {
    throw new ApiError(410, "This post has been deleted", [], "POST_DELETED");
  }

  if (await isBlockedBetween(req.user._id, post.authorId)) {
    throw new ApiError(403, "You cannot view this post", [], "BLOCKED");
  }

  const [enriched] = await enrichPosts([post], req.user._id);
  return res.status(200).json(new ApiResponse(200, enriched, "Post details"));
});

/**
 * Helper to enrich comments and their inline replies
 */
const enrichComments = async (comments, postAuthorId, viewerId) => {
  if (!comments || comments.length === 0) return [];

  const authorIds = comments.map((c) => c.authorId);
  const mentionIds = comments.filter((c) => c.mentionUserId).map((c) => c.mentionUserId);
  const allUserIds = [...authorIds, ...mentionIds];

  const commentIds = comments.map((c) => c._id);

  const [authorMap, myLikes] = await Promise.all([
    batchFormatAuthors(allUserIds, viewerId),
    viewerId
      ? FeedLike.find({
          userId: viewerId,
          targetType: "comment",
          targetId: { $in: commentIds },
        })
          .select("targetId")
          .lean()
      : [],
  ]);

  const likedSet = new Set(myLikes.map((l) => String(l.targetId)));

  return comments.map((c) => {
    const cid = String(c._id);
    const author = authorMap.get(String(c.authorId)) || null;
    let mention = null;
    if (c.mentionUserId) {
      const mAuthor = authorMap.get(String(c.mentionUserId));
      if (mAuthor) {
        mention = { userId: mAuthor.userId, handle: mAuthor.handle };
      }
    }

    return {
      id: cid,
      postId: String(c.postId),
      parentId: c.parentId ? String(c.parentId) : null,
      author,
      body: c.body,
      mention,
      createdAt: c.createdAt,
      editedAt: c.editedAt || null,
      isPostAuthor: String(c.authorId) === String(postAuthorId),
      likeCount: c.likeCount || 0,
      replyCount: c.replyCount || 0,
      likedByMe: likedSet.has(cid),
      isMine: Boolean(viewerId && String(c.authorId) === String(viewerId)),
      replies: [],
    };
  });
};

/**
 * PHASE 1: Comments list (Top-level comments with inline first 2-3 replies)
 * GET /api/v1/feed/posts/:postId/comments?sort=popular|recent&cursor=&limit=
 */
export const listComments = asyncHandler(async (req, res) => {
  const { postId } = req.params;
  if (!mongoose.isValidObjectId(postId)) {
    throw new ApiError(404, "Post not found", [], "POST_NOT_FOUND");
  }

  const post = await FeedPost.findById(postId).select("authorId isDeleted").lean();
  if (!post) throw new ApiError(404, "Post not found", [], "POST_NOT_FOUND");
  if (post.isDeleted) throw new ApiError(410, "Post deleted", [], "POST_DELETED");

  const { blockedIds } = await getFeedBlockAndMuteIds(req.user._id);

  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 20));
  const sort = req.query.sort === "popular" ? { likeCount: -1, _id: -1 } : { _id: -1 };

  const filter = {
    postId: post._id,
    parentId: null,
    isDeleted: false,
  };
  if (blockedIds.length > 0) {
    filter.authorId = { $nin: blockedIds };
  }
  if (req.query.cursor && mongoose.isValidObjectId(req.query.cursor)) {
    filter._id = { $lt: new mongoose.Types.ObjectId(String(req.query.cursor)) };
  }

  const comments = await FeedComment.find(filter)
    .sort(sort)
    .limit(limit + 1)
    .lean();

  const hasMore = comments.length > limit;
  const items = hasMore ? comments.slice(0, limit) : comments;
  const nextCursor = hasMore ? String(items[items.length - 1]._id) : null;

  const topLevelEnriched = await enrichComments(items, post.authorId, req.user._id);

  // Fetch first 3 replies inline for each top-level comment
  const topCommentIds = items.map((c) => c._id);
  if (topCommentIds.length > 0) {
    const replies = await FeedComment.find({
      postId: post._id,
      parentId: { $in: topCommentIds },
      isDeleted: false,
      authorId: { $nin: blockedIds },
    })
      .sort({ createdAt: 1 })
      .lean();

    const repliesEnriched = await enrichComments(replies, post.authorId, req.user._id);
    const repliesByParent = new Map();
    for (const r of repliesEnriched) {
      const pid = String(r.parentId);
      if (!repliesByParent.has(pid)) repliesByParent.set(pid, []);
      if (repliesByParent.get(pid).length < 3) {
        repliesByParent.get(pid).push(r);
      }
    }

    for (const c of topLevelEnriched) {
      c.replies = repliesByParent.get(c.id) || [];
    }
  }

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        items: topLevelEnriched,
        nextCursor,
        hasMore,
      },
      "Comments"
    )
  );
});

/**
 * PHASE 1: Additional replies for one comment
 * GET /api/v1/feed/comments/:commentId/replies?cursor=&limit=
 */
export const listCommentReplies = asyncHandler(async (req, res) => {
  const { commentId } = req.params;
  if (!mongoose.isValidObjectId(commentId)) {
    throw new ApiError(404, "Comment not found", [], "COMMENT_NOT_FOUND");
  }

  const parent = await FeedComment.findById(commentId).select("postId").lean();
  if (!parent) throw new ApiError(404, "Comment not found", [], "COMMENT_NOT_FOUND");

  const post = await FeedPost.findById(parent.postId).select("authorId").lean();
  const { blockedIds } = await getFeedBlockAndMuteIds(req.user._id);

  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 20));
  const filter = {
    parentId: parent._id,
    isDeleted: false,
  };
  if (blockedIds.length > 0) {
    filter.authorId = { $nin: blockedIds };
  }
  if (req.query.cursor && mongoose.isValidObjectId(req.query.cursor)) {
    filter._id = { $gt: new mongoose.Types.ObjectId(String(req.query.cursor)) };
  }

  const replies = await FeedComment.find(filter)
    .sort({ createdAt: 1 })
    .limit(limit + 1)
    .lean();

  const hasMore = replies.length > limit;
  const items = hasMore ? replies.slice(0, limit) : replies;
  const nextCursor = hasMore ? String(items[items.length - 1]._id) : null;

  const enriched = await enrichComments(items, post?.authorId, req.user._id);

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        items: enriched,
        nextCursor,
        hasMore,
      },
      "Replies"
    )
  );
});

/**
 * PHASE 2: Create a post
 * POST /api/v1/feed/posts
 */
export const createPost = asyncHandler(async (req, res) => {
  const { topicId, body } = req.body;

  if (!topicId || !mongoose.isValidObjectId(topicId)) {
    throw new ApiError(400, "Valid topicId is required", [], "VALIDATION_FAILED");
  }

  const topic = await FeedTopic.findById(topicId);
  if (!topic || !topic.isActive) {
    throw new ApiError(404, "Topic not found", [], "TOPIC_NOT_FOUND");
  }
  if (!topic.canPost) {
    throw new ApiError(403, "Posting to this topic is restricted", [], "NOT_ALLOWED");
  }

  const cleanBody = String(body || "").trim();
  if (!cleanBody || cleanBody.length === 0) {
    throw new ApiError(400, "Post body cannot be empty", [], "VALIDATION_FAILED");
  }
  if (cleanBody.length > MAX_POST_LENGTH) {
    throw new ApiError(400, `Post body cannot exceed ${MAX_POST_LENGTH} characters`, [], "VALIDATION_FAILED");
  }

  // Rate limit: max 30 posts per hour
  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
  const postsPastHour = await FeedPost.countDocuments({
    authorId: req.user._id,
    createdAt: { $gte: oneHourAgo },
  });
  if (postsPastHour >= 30) {
    throw new ApiError(429, "Too many posts created. Please try again later.", [], "RATE_LIMITED");
  }

  const post = await FeedPost.create({
    authorId: req.user._id,
    topicId: topic._id,
    body: cleanBody,
  });
  await post.populate("topicId", "name slug");

  const [enriched] = await enrichPosts([post], req.user._id);
  return res.status(201).json(new ApiResponse(201, enriched, "Post created"));
});

/**
 * PHASE 2: Edit my post
 * PATCH /api/v1/feed/posts/:postId
 */
export const updatePost = asyncHandler(async (req, res) => {
  const { postId } = req.params;
  const post = await FeedPost.findById(postId);

  if (!post || post.isDeleted) {
    throw new ApiError(404, "Post not found", [], "POST_NOT_FOUND");
  }

  if (String(post.authorId) !== String(req.user._id)) {
    throw new ApiError(403, "Only the author can edit this post", [], "NOT_ALLOWED");
  }

  // 15-minute edit window
  const ageMs = Date.now() - new Date(post.createdAt).getTime();
  if (ageMs > EDIT_WINDOW_MS) {
    throw new ApiError(403, "Posts cannot be edited after 15 minutes", [], "EDIT_WINDOW_EXPIRED");
  }

  const cleanBody = String(req.body.body || "").trim();
  if (!cleanBody) {
    throw new ApiError(400, "Post body cannot be empty", [], "VALIDATION_FAILED");
  }
  if (cleanBody.length > MAX_POST_LENGTH) {
    throw new ApiError(400, `Post body cannot exceed ${MAX_POST_LENGTH} characters`, [], "VALIDATION_FAILED");
  }

  post.body = cleanBody;
  post.editedAt = new Date();
  await post.save();
  await post.populate("topicId", "name slug");

  const [enriched] = await enrichPosts([post], req.user._id);
  return res.status(200).json(new ApiResponse(200, enriched, "Post updated"));
});

/**
 * PHASE 2: Delete my post
 * DELETE /api/v1/feed/posts/:postId
 */
export const deletePost = asyncHandler(async (req, res) => {
  const { postId } = req.params;
  const post = await FeedPost.findById(postId);

  if (!post || post.isDeleted) {
    throw new ApiError(404, "Post not found", [], "POST_NOT_FOUND");
  }

  const byStaff = String(post.authorId) !== String(req.user._id);
  if (byStaff && !ADMIN_ROLES.includes(req.user.role)) {
    throw new ApiError(403, "Only the author can delete this post", [], "NOT_ALLOWED");
  }

  post.isDeleted = true;
  post.deletedAt = new Date();
  await post.save();

  // Cascade soft-delete comments of this post
  await FeedComment.updateMany(
    { postId: post._id, isDeleted: false },
    { $set: { isDeleted: true, deletedAt: new Date() } }
  );

  if (byStaff) {
    await recordAudit({ actor: req.user, action: "feed.post.delete", targetType: "FeedPost", targetId: post._id, note: req.body?.reason || req.query.reason, ip: req.ip });
  }

  return res.status(204).send();
});

/**
 * PHASE 2: Like a post (Idempotent)
 * PUT /api/v1/feed/posts/:postId/like
 */
export const likePost = asyncHandler(async (req, res) => {
  const { postId } = req.params;
  const post = await FeedPost.findById(postId);

  if (!post || post.isDeleted) {
    throw new ApiError(404, "Post not found", [], "POST_NOT_FOUND");
  }

  let newlyLiked = false;
  try {
    await FeedLike.create({
      userId: req.user._id,
      targetType: "post",
      targetId: post._id,
    });
    newlyLiked = true;
  } catch (err) {
    if (err.code !== 11000) throw err;
  }

  if (newlyLiked) {
    await FeedPost.updateOne({ _id: post._id }, { $inc: { likeCount: 1 } });
    post.likeCount = (post.likeCount || 0) + 1;
  }

  return res.status(200).json(
    new ApiResponse(200, { liked: true, likeCount: post.likeCount }, "Post liked")
  );
});

/**
 * PHASE 2: Unlike a post (Idempotent)
 * DELETE /api/v1/feed/posts/:postId/like
 */
export const unlikePost = asyncHandler(async (req, res) => {
  const { postId } = req.params;
  const post = await FeedPost.findById(postId);

  if (!post || post.isDeleted) {
    throw new ApiError(404, "Post not found", [], "POST_NOT_FOUND");
  }

  const result = await FeedLike.deleteOne({
    userId: req.user._id,
    targetType: "post",
    targetId: post._id,
  });

  if (result.deletedCount > 0) {
    await FeedPost.updateOne({ _id: post._id, likeCount: { $gt: 0 } }, { $inc: { likeCount: -1 } });
    post.likeCount = Math.max(0, (post.likeCount || 0) - 1);
  }

  return res.status(200).json(
    new ApiResponse(200, { liked: false, likeCount: post.likeCount }, "Post unliked")
  );
});

/**
 * PHASE 2: Batched record views
 * POST /api/v1/feed/posts/views
 */
export const recordPostViews = asyncHandler(async (req, res) => {
  const { postIds } = req.body;
  if (!Array.isArray(postIds) || postIds.length === 0) {
    return res.status(200).json(new ApiResponse(200, { viewed: 0 }, "No views recorded"));
  }

  const validIds = postIds.filter((id) => mongoose.isValidObjectId(id));
  const now = Date.now();
  const ONE_HOUR = 60 * 60 * 1000;

  const postsToIncrement = [];
  for (const pid of validIds) {
    const key = `${req.user._id}_${pid}`;
    const lastViewed = recentViews.get(key);
    if (!lastViewed || now - lastViewed > ONE_HOUR) {
      postsToIncrement.push(pid);
      recentViews.set(key, now);
    }
  }

  if (postsToIncrement.length > 0) {
    await FeedPost.updateMany(
      { _id: { $in: postsToIncrement }, authorId: { $ne: req.user._id } },
      { $inc: { viewCount: 1 } }
    );
  }

  return res.status(200).json(new ApiResponse(200, { viewed: postsToIncrement.length }, "Views recorded"));
});

/**
 * PHASE 3: Write comment or reply
 * POST /api/v1/feed/posts/:postId/comments
 */
export const createComment = asyncHandler(async (req, res) => {
  const { postId } = req.params;
  const { body, parentId, mentionUserId } = req.body;

  const post = await FeedPost.findById(postId);
  if (!post || post.isDeleted) {
    throw new ApiError(404, "Post not found", [], "POST_NOT_FOUND");
  }

  if (await isBlockedBetween(req.user._id, post.authorId)) {
    throw new ApiError(403, "You cannot comment on this post", [], "BLOCKED");
  }

  const cleanBody = String(body || "").trim();
  if (!cleanBody) {
    throw new ApiError(400, "Comment body cannot be empty", [], "VALIDATION_FAILED");
  }
  if (cleanBody.length > MAX_COMMENT_LENGTH) {
    throw new ApiError(400, `Comment body cannot exceed ${MAX_COMMENT_LENGTH} characters`, [], "VALIDATION_FAILED");
  }

  // Rate limit: max 60 comments per hour (BE-16)
  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
  const commentsPastHour = await FeedComment.countDocuments({
    authorId: req.user._id,
    createdAt: { $gte: oneHourAgo },
  });
  if (commentsPastHour >= 60) {
    throw new ApiError(429, "Too many comments created. Please try again later.", [], "RATE_LIMITED");
  }

  let parent = null;
  if (parentId) {
    if (!mongoose.isValidObjectId(parentId)) {
      throw new ApiError(400, "Invalid parentId", [], "VALIDATION_FAILED");
    }
    parent = await FeedComment.findById(parentId);
    if (!parent || parent.isDeleted) {
      throw new ApiError(404, "Parent comment not found", [], "COMMENT_NOT_FOUND");
    }
    if (String(parent.postId) !== String(post._id)) {
      throw new ApiError(400, "Parent comment belongs to a different post", [], "VALIDATION_FAILED");
    }
  }

  // BE-17: Support explicit mentionUserId OR automatically parse @handle in body
  let finalMentionUserId = mentionUserId && mongoose.isValidObjectId(mentionUserId) ? mentionUserId : null;
  if (!finalMentionUserId) {
    const handleMatch = cleanBody.match(/@([a-z0-9_]+)/i);
    if (handleMatch) {
      const mentionedUser = await User.findOne({ handle: handleMatch[1].toLowerCase() }).select("_id").lean();
      if (mentionedUser) {
        finalMentionUserId = mentionedUser._id;
      }
    }
  }

  const comment = await FeedComment.create({
    postId: post._id,
    authorId: req.user._id,
    parentId: parent ? parent._id : null,
    mentionUserId: finalMentionUserId,
    body: cleanBody,
  });

  // Increment comment counts
  post.commentCount = (post.commentCount || 0) + 1;
  await post.save();

  if (parent) {
    parent.replyCount = (parent.replyCount || 0) + 1;
    await parent.save();
  }

  const [enriched] = await enrichComments([comment], post.authorId, req.user._id);
  return res.status(201).json(new ApiResponse(201, enriched, "Comment added"));
});

/**
 * PHASE 3: Edit my comment
 * PATCH /api/v1/feed/comments/:commentId
 */
export const updateComment = asyncHandler(async (req, res) => {
  const { commentId } = req.params;
  const comment = await FeedComment.findById(commentId);

  if (!comment || comment.isDeleted) {
    throw new ApiError(404, "Comment not found", [], "COMMENT_NOT_FOUND");
  }

  if (String(comment.authorId) !== String(req.user._id)) {
    throw new ApiError(403, "Only the author can edit this comment", [], "NOT_ALLOWED");
  }

  const ageMs = Date.now() - new Date(comment.createdAt).getTime();
  if (ageMs > EDIT_WINDOW_MS) {
    throw new ApiError(403, "Comments cannot be edited after 15 minutes", [], "EDIT_WINDOW_EXPIRED");
  }

  const cleanBody = String(req.body.body || "").trim();
  if (!cleanBody) {
    throw new ApiError(400, "Comment body cannot be empty", [], "VALIDATION_FAILED");
  }
  if (cleanBody.length > MAX_COMMENT_LENGTH) {
    throw new ApiError(400, `Comment body cannot exceed ${MAX_COMMENT_LENGTH} characters`, [], "VALIDATION_FAILED");
  }

  comment.body = cleanBody;
  comment.editedAt = new Date();
  await comment.save();

  const post = await FeedPost.findById(comment.postId).select("authorId").lean();
  const [enriched] = await enrichComments([comment], post?.authorId, req.user._id);
  return res.status(200).json(new ApiResponse(200, enriched, "Comment updated"));
});

/**
 * PHASE 3: Delete my comment
 * DELETE /api/v1/feed/comments/:commentId
 */
export const deleteComment = asyncHandler(async (req, res) => {
  const { commentId } = req.params;
  const comment = await FeedComment.findById(commentId);

  if (!comment || comment.isDeleted) {
    throw new ApiError(404, "Comment not found", [], "COMMENT_NOT_FOUND");
  }

  const byStaff = String(comment.authorId) !== String(req.user._id);
  if (byStaff && !ADMIN_ROLES.includes(req.user.role)) {
    throw new ApiError(403, "Only the author can delete this comment", [], "NOT_ALLOWED");
  }
  if (byStaff) {
    await recordAudit({ actor: req.user, action: "feed.comment.delete", targetType: "FeedComment", targetId: comment._id, note: req.body?.reason || req.query.reason, ip: req.ip });
  }

  comment.isDeleted = true;
  comment.deletedAt = new Date();
  await comment.save();

  // BE-6: If top-level comment, cascade delete child replies and decrement total count
  if (!comment.parentId) {
    const repliesCount = await FeedComment.countDocuments({
      parentId: comment._id,
      isDeleted: false,
    });
    await FeedComment.updateMany(
      { parentId: comment._id, isDeleted: false },
      { $set: { isDeleted: true, deletedAt: new Date() } }
    );
    const totalRemoved = 1 + repliesCount;
    await FeedPost.updateOne(
      { _id: comment.postId },
      { $inc: { commentCount: -totalRemoved } }
    );
  } else {
    // A reply: lower parent.replyCount by 1 and post.commentCount by 1
    await FeedPost.updateOne(
      { _id: comment.postId, commentCount: { $gt: 0 } },
      { $inc: { commentCount: -1 } }
    );
    await FeedComment.updateOne(
      { _id: comment.parentId, replyCount: { $gt: 0 } },
      { $inc: { replyCount: -1 } }
    );
  }

  return res.status(204).send();
});

/**
 * PHASE 3: Like comment (Idempotent)
 * PUT /api/v1/feed/comments/:commentId/like
 */
export const likeComment = asyncHandler(async (req, res) => {
  const { commentId } = req.params;
  const comment = await FeedComment.findById(commentId);

  if (!comment || comment.isDeleted) {
    throw new ApiError(404, "Comment not found", [], "COMMENT_NOT_FOUND");
  }

  let newlyLiked = false;
  try {
    await FeedLike.create({
      userId: req.user._id,
      targetType: "comment",
      targetId: comment._id,
    });
    newlyLiked = true;
  } catch (err) {
    if (err.code !== 11000) throw err;
  }

  if (newlyLiked) {
    await FeedComment.updateOne({ _id: comment._id }, { $inc: { likeCount: 1 } });
    comment.likeCount = (comment.likeCount || 0) + 1;
  }

  return res.status(200).json(
    new ApiResponse(200, { liked: true, likeCount: comment.likeCount }, "Comment liked")
  );
});

/**
 * PHASE 3: Unlike comment (Idempotent)
 * DELETE /api/v1/feed/comments/:commentId/like
 */
export const unlikeComment = asyncHandler(async (req, res) => {
  const { commentId } = req.params;
  const comment = await FeedComment.findById(commentId);

  if (!comment || comment.isDeleted) {
    throw new ApiError(404, "Comment not found", [], "COMMENT_NOT_FOUND");
  }

  const result = await FeedLike.deleteOne({
    userId: req.user._id,
    targetType: "comment",
    targetId: comment._id,
  });

  if (result.deletedCount > 0) {
    await FeedComment.updateOne({ _id: comment._id, likeCount: { $gt: 0 } }, { $inc: { likeCount: -1 } });
    comment.likeCount = Math.max(0, (comment.likeCount || 0) - 1);
  }

  return res.status(200).json(
    new ApiResponse(200, { liked: false, likeCount: comment.likeCount }, "Comment unliked")
  );
});

/**
 * PHASE 4: Feed Profile
 * GET /api/v1/feed/users/:userId
 */
export const getFeedUserProfile = asyncHandler(async (req, res) => {
  const { userId } = req.params;
  if (!mongoose.isValidObjectId(userId)) {
    throw new ApiError(404, "User not found", [], "USER_NOT_FOUND");
  }

  const targetUser = await User.findById(userId);
  if (!targetUser) throw new ApiError(404, "User not found", [], "USER_NOT_FOUND");

  const callerBlockedTarget = await Block.exists({ blockerId: req.user._id, blockedUserId: targetUser._id });
  if (callerBlockedTarget) {
    throw new ApiError(403, "You have blocked this member", [], "BLOCKED");
  }
  const targetBlockedCaller = await Block.exists({ blockerId: targetUser._id, blockedUserId: req.user._id });
  if (targetBlockedCaller) {
    throw new ApiError(404, "User not found", [], "USER_NOT_FOUND");
  }

  const authorMap = await batchFormatAuthors([targetUser._id], req.user._id);
  const author = authorMap.get(String(targetUser._id));

  const [
    profile,
    followersCount,
    followingCount,
    postsCount,
    commentsCount,
    postsLiked,
    isFollowing,
    followsMe,
    isMuted,
    isBlocked,
    existingLike,
  ] = await Promise.all([
    Profile.findOne({ userId: targetUser._id }).select("country gender").lean(),
    FeedFollow.countDocuments({ followingId: targetUser._id }),
    FeedFollow.countDocuments({ followerId: targetUser._id }),
    FeedPost.countDocuments({ authorId: targetUser._id, isDeleted: false }),
    FeedComment.countDocuments({ authorId: targetUser._id, isDeleted: false }),
    FeedPost.aggregate([
      { $match: { authorId: targetUser._id, isDeleted: false } },
      { $group: { _id: null, totalLikes: { $sum: "$likeCount" } } },
    ]),
    FeedFollow.exists({ followerId: req.user._id, followingId: targetUser._id }),
    FeedFollow.exists({ followerId: targetUser._id, followingId: req.user._id }),
    FeedMute.exists({ userId: req.user._id, mutedUserId: targetUser._id }),
    Block.exists({ blockerId: req.user._id, blockedUserId: targetUser._id }),
    Like.findOne({ fromUserId: req.user._id, toUserId: targetUser._id }).lean(),
  ]);

  const likesCount = postsLiked[0]?.totalLikes || 0;
  const complimentSent = Boolean(existingLike);

  // Check gender eligibility (BE-18)
  const viewerGender = req.user.gender || (await Profile.findOne({ userId: req.user._id }).select("gender"))?.gender;
  const targetGender = targetUser.gender || profile?.gender;
  const isSameGender = Boolean(viewerGender && targetGender && viewerGender.toLowerCase() === targetGender.toLowerCase());

  // BE-11 & BE-18: Determine messageAction and conversationId
  let messageAction = "none";
  let conversationId = null;

  if (String(req.user._id) !== String(targetUser._id)) {
    if (isSameGender || callerBlockedTarget || targetBlockedCaller) {
      messageAction = "none";
    } else {
      const match = await Match.findOne({
        users: { $all: [req.user._id, targetUser._id] },
        status: "active",
      }).lean();

      if (match) {
        messageAction = "chat";
        conversationId = match.conversationId ? String(match.conversationId) : null;
        if (!conversationId) {
          const convo = await Conversation.findOne({
            participants: { $all: [req.user._id, targetUser._id], $size: 2 },
          }).select("_id").lean();
          conversationId = convo ? String(convo._id) : null;
        }
      } else {
        messageAction = "chat";
        const convo = await Conversation.findOne({
          participants: { $all: [req.user._id, targetUser._id], $size: 2 },
        }).select("_id").lean();
        conversationId = convo ? String(convo._id) : null;
      }
    }
  }

  const data = {
    ...author,
    countryName: profile?.country || "Bangladesh",
    joinedAt: targetUser.createdAt,
    followersCount,
    followingCount,
    postsCount,
    commentsCount,
    likesCount,
    isFollowing: Boolean(isFollowing),
    followsMe: Boolean(followsMe),
    isMuted: Boolean(isMuted),
    isBlocked: Boolean(isBlocked),
    complimentSent,
    messageAction,
    conversationId,
  };

  return res.status(200).json(new ApiResponse(200, data, "Feed user profile"));
});

/**
 * PHASE 4: User's posts
 * GET /api/v1/feed/users/:userId/posts?cursor=&limit=
 */
export const listUserPosts = asyncHandler(async (req, res) => {
  const { userId } = req.params;
  if (!mongoose.isValidObjectId(userId)) {
    throw new ApiError(404, "User not found", [], "USER_NOT_FOUND");
  }

  if (await isBlockedBetween(req.user._id, userId)) {
    throw new ApiError(403, "Access restricted", [], "BLOCKED");
  }

  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 20));
  const filter = {
    authorId: userId,
    isDeleted: false,
    isAutoHidden: false,
  };
  if (req.query.cursor && mongoose.isValidObjectId(req.query.cursor)) {
    filter._id = { $lt: new mongoose.Types.ObjectId(String(req.query.cursor)) };
  }

  const posts = await FeedPost.find(filter)
    .populate("topicId", "name slug")
    .sort({ _id: -1 })
    .limit(limit + 1)
    .lean();

  const hasMore = posts.length > limit;
  const items = hasMore ? posts.slice(0, limit) : posts;
  const nextCursor = hasMore ? String(items[items.length - 1]._id) : null;

  const enriched = await enrichPosts(items, req.user._id);

  return res.status(200).json(
    new ApiResponse(200, { items: enriched, nextCursor, hasMore }, "User posts")
  );
});

/**
 * PHASE 4: User's comments
 * GET /api/v1/feed/users/:userId/comments?cursor=&limit=
 */
export const listUserComments = asyncHandler(async (req, res) => {
  const { userId } = req.params;
  if (!mongoose.isValidObjectId(userId)) {
    throw new ApiError(404, "User not found", [], "USER_NOT_FOUND");
  }

  if (await isBlockedBetween(req.user._id, userId)) {
    throw new ApiError(403, "Access restricted", [], "BLOCKED");
  }

  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 20));
  const filter = {
    authorId: userId,
    isDeleted: false,
  };
  if (req.query.cursor && mongoose.isValidObjectId(req.query.cursor)) {
    filter._id = { $lt: new mongoose.Types.ObjectId(String(req.query.cursor)) };
  }

  const comments = await FeedComment.find(filter)
    .sort({ _id: -1 })
    .limit(limit + 1)
    .lean();

  const hasMore = comments.length > limit;
  const items = hasMore ? comments.slice(0, limit) : comments;
  const nextCursor = hasMore ? String(items[items.length - 1]._id) : null;

  const postIds = items.map((c) => c.postId);
  const posts = await FeedPost.find({ _id: { $in: postIds } })
    .populate("authorId", "fullName")
    .select("_id authorId body")
    .lean();

  const postMap = new Map(posts.map((p) => [String(p._id), p]));
  const enrichedComments = await enrichComments(items, null, req.user._id);

  const formatted = enrichedComments.map((c) => {
    const p = postMap.get(String(c.postId));
    return {
      comment: c,
      post: p
        ? {
            id: String(p._id),
            authorDisplayName: formatDisplayName(p.authorId?.fullName),
            bodyPreview: p.body.slice(0, 100),
          }
        : null,
    };
  });

  return res.status(200).json(
    new ApiResponse(200, { items: formatted, nextCursor, hasMore }, "User comments")
  );
});

/**
 * PHASE 4: User's likes (Private to other users, visible to owner)
 * GET /api/v1/feed/users/:userId/likes?cursor=&limit=
 */
export const listUserLikes = asyncHandler(async (req, res) => {
  const { userId } = req.params;
  if (!mongoose.isValidObjectId(userId)) {
    throw new ApiError(404, "User not found", [], "USER_NOT_FOUND");
  }

  // Privacy rule: Only the user themselves can see what they liked
  if (String(req.user._id) !== String(userId)) {
    return res.status(200).json(
      new ApiResponse(200, { items: [], nextCursor: null, hasMore: false }, "User likes are private")
    );
  }

  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 20));
  const filter = {
    userId,
    targetType: "post",
  };
  if (req.query.cursor && mongoose.isValidObjectId(req.query.cursor)) {
    filter._id = { $lt: new mongoose.Types.ObjectId(String(req.query.cursor)) };
  }

  const likes = await FeedLike.find(filter)
    .sort({ _id: -1 })
    .limit(limit + 1)
    .lean();

  const hasMore = likes.length > limit;
  const items = hasMore ? likes.slice(0, limit) : likes;
  const nextCursor = hasMore ? String(items[items.length - 1]._id) : null;

  const postIds = items.map((l) => l.targetId);
  const posts = await FeedPost.find({ _id: { $in: postIds }, isDeleted: false })
    .populate("topicId", "name slug")
    .lean();

  const enriched = await enrichPosts(posts, req.user._id);

  return res.status(200).json(
    new ApiResponse(200, { items: enriched, nextCursor, hasMore }, "User likes")
  );
});

/**
 * PHASE 4: Follow user (Idempotent)
 * PUT /api/v1/feed/users/:userId/follow
 */
export const followUser = asyncHandler(async (req, res) => {
  const { userId } = req.params;
  if (String(req.user._id) === String(userId)) {
    throw new ApiError(400, "You cannot follow yourself", [], "CANNOT_FOLLOW_SELF");
  }

  if (await isBlockedBetween(req.user._id, userId)) {
    throw new ApiError(403, "Cannot follow this member", [], "BLOCKED");
  }

  try {
    await FeedFollow.create({
      followerId: req.user._id,
      followingId: userId,
    });
  } catch (err) {
    if (err.code !== 11000) throw err;
  }

  const followersCount = await FeedFollow.countDocuments({ followingId: userId });
  return res.status(200).json(
    new ApiResponse(200, { following: true, followersCount }, "Followed member")
  );
});

/**
 * PHASE 4: Unfollow user (Idempotent)
 * DELETE /api/v1/feed/users/:userId/follow
 */
export const unfollowUser = asyncHandler(async (req, res) => {
  const { userId } = req.params;

  await FeedFollow.deleteOne({
    followerId: req.user._id,
    followingId: userId,
  });

  const followersCount = await FeedFollow.countDocuments({ followingId: userId });
  return res.status(200).json(
    new ApiResponse(200, { following: false, followersCount }, "Unfollowed member")
  );
});

/**
 * PHASE 4: Followers list (BE-15)
 * GET /api/v1/feed/users/:userId/followers?cursor=&limit=
 */
export const listFollowers = asyncHandler(async (req, res) => {
  const { userId } = req.params;
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 20));

  const filter = { followingId: userId };
  if (req.query.cursor && mongoose.isValidObjectId(req.query.cursor)) {
    filter._id = { $lt: new mongoose.Types.ObjectId(String(req.query.cursor)) };
  }

  const follows = await FeedFollow.find(filter)
    .sort({ _id: -1 })
    .limit(limit + 1)
    .lean();

  const hasMore = follows.length > limit;
  const items = hasMore ? follows.slice(0, limit) : follows;
  const nextCursor = hasMore ? String(items[items.length - 1]._id) : null;

  const followerUserIds = items.map((f) => f.followerId);
  const [authorMap, myFollows] = await Promise.all([
    batchFormatAuthors(followerUserIds, req.user._id),
    FeedFollow.find({
      followerId: req.user._id,
      followingId: { $in: followerUserIds },
    })
      .select("followingId")
      .lean(),
  ]);

  const myFollowSet = new Set(myFollows.map((f) => String(f.followingId)));

  const formatted = followerUserIds
    .map((id) => {
      const a = authorMap.get(String(id));
      if (!a) return null;
      return {
        ...a,
        isFollowing: myFollowSet.has(String(id)),
      };
    })
    .filter(Boolean);

  return res.status(200).json(
    new ApiResponse(200, { items: formatted, nextCursor, hasMore }, "Followers")
  );
});

/**
 * PHASE 4: Following list (BE-15)
 * GET /api/v1/feed/users/:userId/following?cursor=&limit=
 */
export const listFollowing = asyncHandler(async (req, res) => {
  const { userId } = req.params;
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 20));

  const filter = { followerId: userId };
  if (req.query.cursor && mongoose.isValidObjectId(req.query.cursor)) {
    filter._id = { $lt: new mongoose.Types.ObjectId(String(req.query.cursor)) };
  }

  const follows = await FeedFollow.find(filter)
    .sort({ _id: -1 })
    .limit(limit + 1)
    .lean();

  const hasMore = follows.length > limit;
  const items = hasMore ? follows.slice(0, limit) : follows;
  const nextCursor = hasMore ? String(items[items.length - 1]._id) : null;

  const followingUserIds = items.map((f) => f.followingId);
  const [authorMap, myFollows] = await Promise.all([
    batchFormatAuthors(followingUserIds, req.user._id),
    FeedFollow.find({
      followerId: req.user._id,
      followingId: { $in: followingUserIds },
    })
      .select("followingId")
      .lean(),
  ]);

  const myFollowSet = new Set(myFollows.map((f) => String(f.followingId)));

  const formatted = followingUserIds
    .map((id) => {
      const a = authorMap.get(String(id));
      if (!a) return null;
      return {
        ...a,
        isFollowing: myFollowSet.has(String(id)),
      };
    })
    .filter(Boolean);

  return res.status(200).json(
    new ApiResponse(200, { items: formatted, nextCursor, hasMore }, "Following")
  );
});

/**
 * PHASE 4: Search feed (posts or people) (BE-14)
 * GET /api/v1/feed/search?q=&type=posts|people&cursor=&limit=
 */
export const searchFeed = asyncHandler(async (req, res) => {
  const q = String(req.query.q || "").trim();
  const type = req.query.type === "people" ? "people" : "posts";
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 20));

  if (!q || q.length < 2) {
    return res.status(200).json(
      new ApiResponse(200, { items: [], nextCursor: null, hasMore: false }, "Query too short")
    );
  }

  const { blockedIds, mutedIds } = await getFeedBlockAndMuteIds(req.user._id);

  if (type === "people") {
    const users = await User.find({
      $or: [
        { fullName: { $regex: escapeRegex(q), $options: "i" } },
        { handle: { $regex: escapeRegex(q), $options: "i" } },
      ],
      _id: { $nin: blockedIds },
    })
      .limit(limit)
      .lean();

    const userIds = users.map((u) => u._id);
    const [authorMap, myFollows] = await Promise.all([
      batchFormatAuthors(userIds, req.user._id),
      FeedFollow.find({
        followerId: req.user._id,
        followingId: { $in: userIds },
      })
        .select("followingId")
        .lean(),
    ]);

    const myFollowSet = new Set(myFollows.map((f) => String(f.followingId)));

    const formatted = userIds
      .map((id) => {
        const a = authorMap.get(String(id));
        if (!a) return null;
        return {
          ...a,
          isFollowing: myFollowSet.has(String(id)),
        };
      })
      .filter(Boolean);

    return res.status(200).json(
      new ApiResponse(200, { items: formatted, nextCursor: null, hasMore: false }, "People search")
    );
  }

  // Type === "posts"
  const filter = {
    body: { $regex: escapeRegex(q), $options: "i" },
    isDeleted: false,
    isAutoHidden: false,
    authorId: { $nin: [...blockedIds, ...mutedIds] },
  };

  const posts = await FeedPost.find(filter)
    .populate("topicId", "name slug")
    .sort({ _id: -1 })
    .limit(limit)
    .lean();

  const enriched = await enrichPosts(posts, req.user._id);
  return res.status(200).json(
    new ApiResponse(200, { items: enriched, nextCursor: null, hasMore: false }, "Posts search")
  );
});

/**
 * PHASE 4: Search user's feed
 * GET /api/v1/feed/users/:userId/search?q=&type=posts|comments&cursor=&limit=
 */
export const searchUserFeed = asyncHandler(async (req, res) => {
  const { userId } = req.params;
  const q = String(req.query.q || "").trim();
  const type = req.query.type === "comments" ? "comments" : "posts";
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 20));

  if (!q) {
    return res.status(200).json(
      new ApiResponse(200, { items: [], nextCursor: null, hasMore: false }, "Empty query")
    );
  }

  if (type === "comments") {
    const comments = await FeedComment.find({
      authorId: userId,
      body: { $regex: escapeRegex(q), $options: "i" },
      isDeleted: false,
    })
      .limit(limit)
      .lean();

    const enriched = await enrichComments(comments, null, req.user._id);
    return res.status(200).json(
      new ApiResponse(200, { items: enriched, nextCursor: null, hasMore: false }, "User comments search")
    );
  }

  const posts = await FeedPost.find({
    authorId: userId,
    body: { $regex: escapeRegex(q), $options: "i" },
    isDeleted: false,
    isAutoHidden: false,
  })
    .populate("topicId", "name slug")
    .limit(limit)
    .lean();

  const enriched = await enrichPosts(posts, req.user._id);
  return res.status(200).json(
    new ApiResponse(200, { items: enriched, nextCursor: null, hasMore: false }, "User posts search")
  );
});

/**
 * PHASE 5: Mute posts from a member
 * PUT /api/v1/feed/users/:userId/mute
 */
export const muteUser = asyncHandler(async (req, res) => {
  const { userId } = req.params;
  try {
    await FeedMute.create({
      userId: req.user._id,
      mutedUserId: userId,
    });
  } catch (err) {
    if (err.code !== 11000) throw err;
  }
  return res.status(200).json(new ApiResponse(200, { muted: true }, "Member muted on feed"));
});

/**
 * PHASE 5: Unmute posts from a member
 * DELETE /api/v1/feed/users/:userId/mute
 */
export const unmuteUser = asyncHandler(async (req, res) => {
  const { userId } = req.params;
  await FeedMute.deleteOne({
    userId: req.user._id,
    mutedUserId: userId,
  });
  return res.status(200).json(new ApiResponse(200, { muted: false }, "Member unmuted on feed"));
});

/**
 * PHASE 5: List members muted by caller (BE-7)
 * GET /api/v1/feed/mutes
 */
export const listMyMutes = asyncHandler(async (req, res) => {
  const mutes = await FeedMute.find({ userId: req.user._id }).lean();
  const mutedUserIds = mutes.map((m) => m.mutedUserId);
  const authorMap = await batchFormatAuthors(mutedUserIds, req.user._id);
  const items = mutedUserIds.map((id) => authorMap.get(String(id))).filter(Boolean);
  return res.status(200).json(new ApiResponse(200, { items }, "Muted members"));
});

