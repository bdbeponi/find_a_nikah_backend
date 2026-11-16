import mongoose, { Schema } from "mongoose";

const feedFollowSchema = new Schema(
  {
    followerId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    followingId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
  },
  { timestamps: true }
);

feedFollowSchema.index({ followerId: 1, followingId: 1 }, { unique: true });

export const FeedFollow = mongoose.model("FeedFollow", feedFollowSchema);

