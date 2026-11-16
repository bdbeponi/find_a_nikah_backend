import mongoose, { Schema } from "mongoose";

const feedLikeSchema = new Schema(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    targetType: {
      type: String,
      enum: ["post", "comment"],
      required: true,
    },
    targetId: {
      type: Schema.Types.ObjectId,
      required: true,
      index: true,
    },
  },
  { timestamps: true }
);

feedLikeSchema.index({ userId: 1, targetType: 1, targetId: 1 }, { unique: true });

export const FeedLike = mongoose.model("FeedLike", feedLikeSchema);

