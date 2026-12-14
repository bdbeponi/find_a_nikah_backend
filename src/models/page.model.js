import mongoose, { Schema } from "mongoose";

/**
 * A website page the admin edits: home, about, contact, privacy policy, or any
 * new one. Built-in pages have defaults in page.controllers.js, so a row only
 * exists once somebody has saved an edit - an empty collection still serves a
 * complete site.
 *
 * `body` is plain text with "## " headings, never HTML: the site renders it as
 * text, so a page edit cannot inject script into every visitor's browser.
 * `data` holds the named fields a page layout reads (hero title, phone, ...).
 */
const pageSchema = new Schema(
  {
    slug: { type: String, required: true, unique: true, trim: true, lowercase: true },
    title: { type: String, required: true, trim: true, maxlength: 160 },
    metaDescription: { type: String, trim: true, maxlength: 300 },
    body: { type: String, default: "", maxlength: 50000 },
    data: { type: Map, of: String, default: {} },
    isPublished: { type: Boolean, default: true },
    showInFooter: { type: Boolean, default: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true }
);

export const Page = mongoose.model("Page", pageSchema);
