import mongoose, { Schema } from "mongoose";

const feedMuteSchema = new Schema(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    mutedUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
  },
  { timestamps: true }
);

feedMuteSchema.index({ userId: 1, mutedUserId: 1 }, { unique: true });

export const FeedMute = mongoose.model("FeedMute", feedMuteSchema);

