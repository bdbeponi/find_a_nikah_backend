import mongoose, { Schema } from "mongoose";

// From the public contact form. Visitors have no account, so this is not a
// SupportTicket (which hangs off a user).
const contactMessageSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    email: { type: String, required: true, trim: true, lowercase: true, maxlength: 200 },
    phone: { type: String, trim: true, maxlength: 40 },
    subject: { type: String, trim: true, maxlength: 200 },
    message: { type: String, required: true, trim: true, maxlength: 5000 },
    isHandled: { type: Boolean, default: false },
  },
  { timestamps: true }
);

contactMessageSchema.index({ isHandled: 1, createdAt: -1 });

export const ContactMessage = mongoose.model("ContactMessage", contactMessageSchema);
