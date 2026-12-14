import mongoose from "mongoose";
import { asyncHandler } from "../utils/asyncHandler.js";
import { ApiError } from "../utils/apiError.js";
import { ApiResponse } from "../utils/apiResponse.js";
import { requireString } from "../utils/requireString.js";
import { FeedTopic } from "../models/feedTopic.model.js";
import { FeedPost } from "../models/feedPost.model.js";
import { recordAudit } from "../services/audit.service.js";

/** "Converts & Reverts!" → "converts-reverts". Exported for the self-check. */
export const slugify = (name) =>
  String(name).toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);

// Only these fields are editable; anything else in the body is ignored
const pickTopic = (body = {}) => {
  const out = {};
  if (body.name !== undefined) out.name = requireString(body.name, "Name").slice(0, 60);
  if (body.description !== undefined) out.description = String(body.description || "").trim().slice(0, 300);
  if (body.sortOrder !== undefined) {
    const n = Number(body.sortOrder);
    if (!Number.isInteger(n) || n < 0 || n > 999) throw new ApiError(400, "Sort order must be a whole number from 0 to 999");
    out.sortOrder = n;
  }
  if (typeof body.canPost === "boolean") out.canPost = body.canPost;
  if (typeof body.isActive === "boolean") out.isActive = body.isActive;
  return out;
};

const checkId = (id) => {
  if (!mongoose.isValidObjectId(id)) throw new ApiError(404, "Topic not found");
  return id;
};

const duplicate = (err) => {
  if (err?.code === 11000) throw new ApiError(409, "A topic with this name already exists");
  throw err;
};

/** GET /api/v1/admin/topics - all topics, hidden ones too, with post counts. */
const listTopicsAdmin = asyncHandler(async (req, res) => {
  const [topics, counts] = await Promise.all([
    FeedTopic.find().sort({ sortOrder: 1, name: 1 }).lean(),
    FeedPost.aggregate([{ $match: { isDeleted: { $ne: true } } }, { $group: { _id: "$topicId", n: { $sum: 1 } } }]),
  ]);
  const byTopic = new Map(counts.map((c) => [String(c._id), c.n]));
  const rows = topics.map((t) => ({ ...t, postCount: byTopic.get(String(t._id)) || 0 }));
  return res.status(200).json(new ApiResponse(200, rows, "Feed topics"));
});

/** POST /api/v1/admin/topics */
const createTopic = asyncHandler(async (req, res) => {
  const fields = pickTopic(req.body);
  if (!fields.name) throw new ApiError(400, "Name is required");
  const slug = slugify(fields.name);
  if (!slug) throw new ApiError(400, "Name needs at least one letter or number");

  const topic = await FeedTopic.create({ ...fields, slug }).catch(duplicate);
  await recordAudit({ actor: req.user, action: "topic.created", targetType: "FeedTopic", targetId: topic._id, note: topic.name, ip: req.ip });
  return res.status(201).json(new ApiResponse(201, topic, "Topic created"));
});

/** PATCH /api/v1/admin/topics/:id - renaming keeps the slug, so links stay valid. */
const updateTopic = asyncHandler(async (req, res) => {
  const topic = await FeedTopic.findByIdAndUpdate(checkId(req.params.id), { $set: pickTopic(req.body) }, { new: true, runValidators: true })
    .lean()
    .catch(duplicate);
  if (!topic) throw new ApiError(404, "Topic not found");
  await recordAudit({ actor: req.user, action: "topic.updated", targetType: "FeedTopic", targetId: topic._id, note: topic.name, ip: req.ip });
  return res.status(200).json(new ApiResponse(200, topic, "Topic saved"));
});

/** DELETE /api/v1/admin/topics/:id - only while empty; a topic with posts is hidden instead. */
const deleteTopic = asyncHandler(async (req, res) => {
  const inUse = await FeedPost.exists({ topicId: checkId(req.params.id) });
  if (inUse) throw new ApiError(409, "This topic has posts. Turn it off instead of deleting it.");
  const topic = await FeedTopic.findByIdAndDelete(req.params.id).lean();
  if (!topic) throw new ApiError(404, "Topic not found");
  await recordAudit({ actor: req.user, action: "topic.deleted", targetType: "FeedTopic", targetId: topic._id, note: topic.name, ip: req.ip });
  return res.status(200).json(new ApiResponse(200, null, "Topic deleted"));
});

export { listTopicsAdmin, createTopic, updateTopic, deleteTopic };
