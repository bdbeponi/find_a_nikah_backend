import { Router } from "express";
import { verifyJWT } from "../middlewares/auth.middlewares.js";
import {
  getMyFeedAuthor,
  listTopics,
  listPosts,
  getPostById,
  createPost,
  updatePost,
  deletePost,
  likePost,
  unlikePost,
  recordPostViews,
  listComments,
  listCommentReplies,
  createComment,
  updateComment,
  deleteComment,
  likeComment,
  unlikeComment,
  getFeedUserProfile,
  listUserPosts,
  listUserComments,
  listUserLikes,
  followUser,
  unfollowUser,
  listFollowers,
  listFollowing,
  searchFeed,
  searchUserFeed,
  muteUser,
  unmuteUser,
  listMyMutes,
} from "../controllers/feed.controllers.js";

const feedRouter = Router();
feedRouter.use(verifyJWT);

// Phase 0: Topics
feedRouter.route("/topics").get(listTopics);

// Phase 0: Feed Author
feedRouter.route("/me").get(getMyFeedAuthor);

// Phase 5: List Mutes (must precede parameterized routes)
feedRouter.route("/mutes").get(listMyMutes);

// Phase 4: Search (must precede parameterized routes)
feedRouter.route("/search").get(searchFeed);

// Phase 1 & 2: Posts
feedRouter.route("/posts").get(listPosts).post(createPost);
feedRouter.route("/posts/views").post(recordPostViews);

feedRouter
  .route("/posts/:postId")
  .get(getPostById)
  .patch(updatePost)
  .delete(deletePost);

feedRouter
  .route("/posts/:postId/like")
  .put(likePost)
  .delete(unlikePost);

// Phase 1 & 3: Comments
feedRouter
  .route("/posts/:postId/comments")
  .get(listComments)
  .post(createComment);

feedRouter
  .route("/comments/:commentId")
  .patch(updateComment)
  .delete(deleteComment);

feedRouter
  .route("/comments/:commentId/like")
  .put(likeComment)
  .delete(unlikeComment);

feedRouter.route("/comments/:commentId/replies").get(listCommentReplies);

// Phase 4: Users, Profiles, Follows
feedRouter.route("/users/:userId").get(getFeedUserProfile);
feedRouter.route("/users/:userId/posts").get(listUserPosts);
feedRouter.route("/users/:userId/comments").get(listUserComments);
feedRouter.route("/users/:userId/likes").get(listUserLikes);

feedRouter
  .route("/users/:userId/follow")
  .put(followUser)
  .delete(unfollowUser);

feedRouter.route("/users/:userId/followers").get(listFollowers);
feedRouter.route("/users/:userId/following").get(listFollowing);
feedRouter.route("/users/:userId/search").get(searchUserFeed);

// Phase 5: Mute
feedRouter
  .route("/users/:userId/mute")
  .put(muteUser)
  .delete(unmuteUser);

export default feedRouter;

