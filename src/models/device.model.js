import mongoose, { Schema } from "mongoose";

const deviceSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    token: { type: String, required: true, trim: true },
    platform: { type: String, enum: ["android", "ios", "web"], default: "android" },
    lastActiveAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

deviceSchema.index({ userId: 1, token: 1 }, { unique: true });

export const Device = mongoose.model("Device", deviceSchema);

