import mongoose, { Schema } from "mongoose";

const feedCommentSchema = new Schema(
  {
    postId: {
      type: Schema.Types.ObjectId,
      ref: "FeedPost",
      required: true,
      index: true,
    },
    authorId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    parentId: {
      type: Schema.Types.ObjectId,
      ref: "FeedComment",
      default: null,
      index: true,
    },
    mentionUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    body: {
      type: String,
      required: true,
      trim: true,
      maxlength: 2000,
    },
    likeCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    replyCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    editedAt: {
      type: Date,
      default: null,
    },
    isDeleted: {
      type: Boolean,
      default: false,
      index: true,
    },
    deletedAt: {
      type: Date,
      default: null,
    },
    reportCount: {
      type: Number,
      default: 0,
    },
  },
  { timestamps: true }
);

feedCommentSchema.index({ postId: 1, parentId: 1, createdAt: 1 });
feedCommentSchema.index({ postId: 1, parentId: 1, likeCount: -1 });
feedCommentSchema.index({ authorId: 1, createdAt: -1 });

export const FeedComment = mongoose.model("FeedComment", feedCommentSchema);

