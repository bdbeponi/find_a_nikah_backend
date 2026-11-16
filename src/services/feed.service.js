import { User } from "../models/user.model.js";
import { Profile } from "../models/profile.model.js";
import { ProfilePhoto } from "../models/profilePhoto.model.js";
import { Block } from "../models/block.model.js";
import { FeedMute } from "../models/feedMute.model.js";
import { VISIBILITY } from "../constants.js";

const COUNTRY_MAP = {
  bangladesh: "bd",
  pakistan: "pk",
  india: "in",
  "united kingdom": "gb",
  uk: "gb",
  "united states": "us",
  usa: "us",
  canada: "ca",
  australia: "au",
  egypt: "eg",
  "saudi arabia": "sa",
  uae: "ae",
  malaysia: "my",
  indonesia: "id",
  turkey: "tr",
  germany: "de",
  france: "fr",
};

export const getCountryCode = (countryName) => {
  if (!countryName) return "bd";
  const clean = String(countryName).trim().toLowerCase();
  if (clean.length === 2) return clean;
  return COUNTRY_MAP[clean] || "bd";
};

export const formatDisplayName = (fullName) => {
  if (!fullName || !String(fullName).trim()) return "Member";
  const parts = String(fullName).trim().split(/\s+/);
  if (parts.length === 1) {
    const first = parts[0];
    return first.charAt(0).toUpperCase() + first.slice(1);
  }
  const first = parts[0].charAt(0).toUpperCase() + parts[0].slice(1);
  const lastInitial = parts[parts.length - 1].charAt(0).toUpperCase();
  return `${first} ${lastInitial}.`;
};

export const generateCandidateHandle = (fullName) => {
  const parts = String(fullName || "user").trim().toLowerCase().split(/\s+/);
  const random4 = Math.floor(1000 + Math.random() * 9000);
  if (parts.length >= 2) {
    const first = parts[0].replace(/[^a-z0-9]/g, "");
    const last = parts[parts.length - 1].replace(/[^a-z0-9]/g, "");
    const initial = last ? last.charAt(0) : "x";
    return `${first || "user"}_${initial}${random4}`;
  }
  const single = parts[0].replace(/[^a-z0-9]/g, "");
  return `${single || "user"}_${random4}`;
};

export const ensureUserHandle = async (user) => {
  if (user.handle) return user.handle;

  let candidate = generateCandidateHandle(user.fullName);
  for (let attempt = 0; attempt < 5; attempt++) {
    const exists = await User.exists({ handle: candidate });
    if (!exists) {
      await User.updateOne({ _id: user._id }, { $set: { handle: candidate } });
      user.handle = candidate;
      return candidate;
    }
    candidate = generateCandidateHandle(user.fullName);
  }
  const fallback = `user_${user._id.toString().slice(-4)}${Math.floor(1000 + Math.random() * 9000)}`;
  await User.updateOne({ _id: user._id }, { $set: { handle: fallback } });
  user.handle = fallback;
  return fallback;
};

export const getFeedBlockAndMuteIds = async (viewerId) => {
  if (!viewerId) return { blockedIds: [], mutedIds: [] };

  const [blocks, mutes] = await Promise.all([
    Block.find({
      $or: [{ blockerId: viewerId }, { blockedUserId: viewerId }],
    })
      .select("blockerId blockedUserId")
      .lean(),
    FeedMute.find({ userId: viewerId }).select("mutedUserId").lean(),
  ]);

  const blockedSet = new Set();
  for (const b of blocks) {
    if (String(b.blockerId) === String(viewerId)) {
      blockedSet.add(String(b.blockedUserId));
    } else {
      blockedSet.add(String(b.blockerId));
    }
  }

  const mutedSet = new Set(mutes.map((m) => String(m.mutedUserId)));

  return {
    blockedIds: Array.from(blockedSet),
    mutedIds: Array.from(mutedSet),
  };
};

export const batchFormatAuthors = async (userIds, viewerId) => {
  if (!userIds || userIds.length === 0) return new Map();

  const uniqueIds = Array.from(new Set(userIds.map((id) => String(id))));

  const [users, profiles, photos] = await Promise.all([
    User.find({ _id: { $in: uniqueIds } })
      .select("fullName handle isVerified accountStatus")
      .lean(),
    Profile.find({ userId: { $in: uniqueIds } })
      .select("userId country images faceVerification")
      .lean(),
    ProfilePhoto.find({
      userId: { $in: uniqueIds },
      isApproved: true,
      visibility: VISIBILITY.PUBLIC,
    })
      .sort({ isPrimary: -1 })
      .select("userId url")
      .lean(),
  ]);

  const profileMap = new Map(profiles.map((p) => [String(p.userId), p]));
  const photoMap = new Map();
  for (const ph of photos) {
    if (!photoMap.has(String(ph.userId))) {
      photoMap.set(String(ph.userId), ph.url);
    }
  }

  const result = new Map();
  for (const u of users) {
    const uid = String(u._id);
    let handle = u.handle;
    if (!handle) {
      handle = generateCandidateHandle(u.fullName);
      // Non-blocking update
      User.updateOne({ _id: u._id }, { $set: { handle } }).catch(() => {});
    }

    const prof = profileMap.get(uid);
    const photoUrl = photoMap.get(uid) || prof?.images?.[0] || null;
    const photoThumbUrl = photoUrl ? `${photoUrl}?w=128` : null;
    const countryCode = getCountryCode(prof?.country);

    const isDeleted = u.accountStatus === "deleted" || u.accountStatus === "deactivated";
    const isVerified = Boolean(u.isVerified || prof?.faceVerification?.isFaceVerified);

    result.set(uid, {
      userId: uid,
      displayName: isDeleted ? "Deleted member" : formatDisplayName(u.fullName),
      handle: isDeleted ? "deleted" : handle,
      photoUrl: isDeleted ? null : photoUrl,
      photoThumbUrl: isDeleted ? null : photoThumbUrl,
      countryCode: isDeleted ? "bd" : countryCode,
      isVerified: isDeleted ? false : isVerified,
      isMe: Boolean(viewerId && uid === String(viewerId)),
    });
  }

  return result;
};

