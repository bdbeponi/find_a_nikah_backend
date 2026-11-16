import mongoose, { Schema } from "mongoose";
import { MESSAGE_TYPES } from "../constants.js";

const messageSchema = new Schema(
  {
    conversationId: {
      type: Schema.Types.ObjectId,
      ref: "Conversation",
      required: true,
    },
    senderId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    // Stored rather than derived from the conversation, so "my unread messages"
    // across every thread is one indexed query instead of a fan-out.
    receiverId: { type: Schema.Types.ObjectId, ref: "User", required: true },

    messageType: { type: String, enum: MESSAGE_TYPES, default: "text" },
    text: { type: String, trim: true, maxlength: 5000 },
    attachmentUrl: { type: String },
    attachmentStorageKey: { type: String },
    durationSeconds: { type: Number, min: 1, max: 120 },

    isDelivered: { type: Boolean, default: false },
    deliveredAt: { type: Date },

    isRead: { type: Boolean, default: false },
    readAt: { type: Date },
    isSeen: { type: Boolean, default: false },
    seenAt: { type: Date },

    replyToId: {
      type: Schema.Types.ObjectId,
      ref: "Message",
      default: null,
    },

    // Sender-side delete. The other person keeps their copy, so the row stays
    // and only the body is blanked on read.
    deletedBy: [{ type: Schema.Types.ObjectId, ref: "User" }],
    // Delete for everyone within 1 hour.
    deletedForEveryone: { type: Boolean, default: false },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

/**
 * The page query, and the reason messages use a cursor rather than skip/limit:
 * a long conversation would make `skip: 5000` walk five thousand documents on
 * every scroll. `_id` descending after this index is a seek, not a scan.
 */
messageSchema.index({ conversationId: 1, createdAt: -1 });
// Unread badge across all threads
messageSchema.index({ receiverId: 1, isRead: 1, createdAt: -1 });
messageSchema.index({ receiverId: 1, isDelivered: 1 });

// A text message with no text is a bug somewhere upstream; better to refuse it
// than to render an empty bubble. Deleted for everyone messages are cleared.
messageSchema.pre("validate", function (next) {
  if (this.deletedForEveryone) {
    return next();
  }

  if (this.messageType === "text" && !this.text?.trim()) {
    return next(new Error("A text message cannot be empty"));
  }
  if (this.messageType === "image" && !this.attachmentUrl) {
    return next(new Error("An image message needs an attachment"));
  }
  if (this.messageType === "audio" && !this.attachmentUrl) {
    return next(new Error("An audio message needs an attachment"));
  }

  // Keep isRead and isSeen in sync
  if (this.isRead && !this.isSeen) {
    this.isSeen = true;
    this.seenAt = this.readAt || new Date();
  }
  if (this.isSeen && !this.isRead) {
    this.isRead = true;
    this.readAt = this.seenAt || new Date();
  }
  if ((this.isRead || this.isSeen) && !this.isDelivered) {
    this.isDelivered = true;
    this.deliveredAt = this.deliveredAt || this.readAt || this.seenAt || new Date();
  }

  next();
});

export const Message = mongoose.model("Message", messageSchema);
