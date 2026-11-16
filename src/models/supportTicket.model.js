import mongoose, { Schema } from "mongoose";
import {
  SUPPORT_TICKET_STATUSES,
  SUPPORT_TICKET_CATEGORIES,
  SUPPORT_TICKET_PRIORITIES,
} from "../constants.js";

const ticketMessageSchema = new Schema(
  {
    senderId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    senderRole: {
      type: String,
      enum: ["user", "support", "admin"],
      default: "user",
    },
    senderName: {
      type: String,
      trim: true,
    },
    text: {
      type: String,
      required: true,
      trim: true,
      maxlength: 5000,
    },
    attachments: [
      {
        url: { type: String },
        storageKey: { type: String },
      },
    ],
  },
  { timestamps: true }
);

const supportTicketSchema = new Schema(
  {
    ticketNumber: {
      type: String,
      unique: true,
      index: true,
    },
    userId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    subject: {
      type: String,
      required: true,
      trim: true,
      maxlength: 200,
    },
    category: {
      type: String,
      enum: SUPPORT_TICKET_CATEGORIES,
      default: "general",
    },
    priority: {
      type: String,
      enum: SUPPORT_TICKET_PRIORITIES,
      default: "medium",
    },
    status: {
      type: String,
      enum: SUPPORT_TICKET_STATUSES,
      default: "open",
      index: true,
    },
    assignedTo: {
      type: Schema.Types.ObjectId,
      ref: "User",
    },
    messages: [ticketMessageSchema],
    lastMessageAt: {
      type: Date,
      default: Date.now,
    },
    lastMessagePreview: {
      type: String,
      maxlength: 200,
    },
  },
  { timestamps: true }
);

supportTicketSchema.pre("save", function (next) {
  if (!this.ticketNumber) {
    const timestamp = Date.now().toString().slice(-6);
    const random = Math.floor(1000 + Math.random() * 9000);
    this.ticketNumber = `TIC-${timestamp}${random}`;
  }
  next();
});

supportTicketSchema.index({ userId: 1, createdAt: -1 });
supportTicketSchema.index({ status: 1, updatedAt: -1 });

export const SupportTicket = mongoose.model(
  "SupportTicket",
  supportTicketSchema
);
