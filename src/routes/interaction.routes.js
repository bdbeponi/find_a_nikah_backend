import { Router } from "express";
import { verifyJWT } from "../middlewares/auth.middlewares.js";
import {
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
} from "../controllers/interaction.controllers.js";

/**
 * Five routers, not one mounted at the version root.
 *
 * `router.use(verifyJWT)` guards everything that reaches that router.
 */
export const likeRouter = Router();
likeRouter.use(verifyJWT);
// Named routes first: /likes/who-liked-me would otherwise be read as a user id
likeRouter.route("/").get(getLikeList);
likeRouter.route("/like-list").get(getLikeList);
likeRouter.route("/complements").get(getMyComplements);
likeRouter.route("/my-complements").get(getMyComplements);
likeRouter.route("/who-complemented-me").get(getMyComplements);
likeRouter.route("/complement/:userId").post(complementMember);
likeRouter.route("/complement-back/:userId").post(complementMember);
likeRouter.route("/:userId/complement").post(complementMember);
likeRouter.route("/who-liked-me").get(getWhoLikedMe);
likeRouter.route("/received").get(getWhoLikedMe);
likeRouter.route("/sent").get(getLikesSent);
likeRouter.route("/compliments-sent").get(getComplimentsSent);
likeRouter.route("/complements-sent").get(getComplimentsSent);
likeRouter.route("/:userId").post(likeMember).delete(unlikeMember);

export const passRouter = Router();
passRouter.use(verifyJWT);
passRouter.route("/").get(getPassedMembers);
passRouter.route("/:userId").post(passMember).delete(unpassMember);

export const matchRouter = Router();
matchRouter.use(verifyJWT);
matchRouter.route("/").get(getMatches);
matchRouter.route("/my-matches").get(getMyMatches);
matchRouter.route("/all").get(getMyMatches);
matchRouter.route("/unmatched").get((req, res, next) => {
  req.query.status = "unmatched";
  return getMatches(req, res, next);
});
matchRouter.route("/:id").delete(unmatch);
matchRouter.route("/:id/conversation").get(getMatchConversation);

export const blockRouter = Router();
blockRouter.use(verifyJWT);
blockRouter.route("/").get(getBlocks).post(blockMember);
blockRouter.route("/:userId").post(blockMember).delete(unblockMember);

export const reportRouter = Router();
reportRouter.use(verifyJWT);
reportRouter.route("/reasons").get(getReportReasons);
reportRouter.route("/").post(createReport);
reportRouter.route("/mine").get(getMyReports);

export const favoriteRouter = Router();
favoriteRouter.use(verifyJWT);
favoriteRouter.route("/").get(listFavorites);
favoriteRouter.route("/check/:userId").get(checkFavorite);
favoriteRouter.route("/:userId").post(addFavorite).delete(removeFavorite);
