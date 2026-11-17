import mongoose from "mongoose";
import { asyncHandler } from "../utils/asyncHandler.js";
import { ApiError } from "../utils/apiError.js";
import { ApiResponse } from "../utils/apiResponse.js";
import { Profile } from "../models/profile.model.js";
import { User } from "../models/user.model.js";
import { Education } from "../models/education.model.js";
import { Profession } from "../models/profession.model.js";
import { Family } from "../models/family.model.js";
import { PartnerPreference } from "../models/partnerPreference.model.js";
import { ProfilePhoto } from "../models/profilePhoto.model.js";
import { ProfileVerification } from "../models/profileVerification.model.js";
import { ProfileView } from "../models/profileView.model.js";
import { Like } from "../models/like.model.js";
import { Pass } from "../models/pass.model.js";
import { Match } from "../models/match.model.js";
import { Conversation } from "../models/conversation.model.js";
import { Subscription } from "../models/subscription.model.js";
import { getBlockedUserIds } from "../services/block.service.js";
import { getEntitlements } from "../services/entitlement.service.js";
import {
  buildSearchFilter,
  pickSort,
  preferenceToFilter,
} from "../services/search.service.js";
import { buildPaginationMeta, getPagination } from "../utils/pagination.js";
import { ACCOUNT_STATUS, PROFILE_STATUS, VISIBILITY } from "../constants.js";
import { parseCoords, calculateDistanceKm, calculateAge } from "../utils/geo.js";

/**
 * Which of somebody's photos this viewer is allowed to see.
 *
 * Pure and exported, because getting it wrong is silent in exactly the wrong
 * direction: an unapproved or private photo shown to a stranger looks like a
 * working feature. Two independent gates, and both have to pass - moderation
 * (isApproved) and the member's own choice (visibility).
 */
export const visiblePhotos = (photos = [], { isOwner = false, isMatch = false } = {}) => {
  if (isOwner) return photos;

  return photos.filter((photo) => {
    if (!photo.isApproved) return false;
    if (photo.visibility === VISIBILITY.PUBLIC) return true;
    if (photo.visibility === VISIBILITY.MATCHES_ONLY) return isMatch;
    return false;
  });
};

/**
 * The shape another member sees.
 *
 * Contact details need both a match and a paid plan: a match alone is not
 * enough (the whole point of the plan is the introduction), and a paid plan
 * alone would sell everybody's phone number to anybody with a card.
 */
export const buildPublicProfile = ({
  user,
  profile,
  photos = [],
  education = [],
  profession = [],
  family = null,
  isMatch = false,
  canSeeContactDetails = false,
}) => {
  const contact =
    isMatch && canSeeContactDetails
      ? { phone: user.phone, email: user.email }
      : {};

  return {
    userId: user._id,
    fullName: user.fullName,
    isVerified: user.isVerified,
    lastActiveAt: user.lastActiveAt,
    ...contact,
    profile,
    photos,
    education,
    // toPublicJSON drops the income unless this viewer is allowed it
    profession: profession.map((row) =>
      typeof row.toPublicJSON === "function" ? row.toPublicJSON(isMatch) : row
    ),
    family,
    isMatch,
  };
};

/** The card shape for a list. One query for the photos, not one per row. */
export const toCards = async (profiles) => {
  if (!profiles.length) return [];

  const userIds = profiles.map((profile) => profile.userId);

  const [users, photos, approvedVerifications] = await Promise.all([
    User.find({ _id: { $in: userIds } })
      .select("fullName isVerified lastActiveAt gender isAgeVerified isIdVerified")
      .lean(),
    ProfilePhoto.find({ userId: { $in: userIds }, isApproved: true, isPrimary: true })
      .select("userId url visibility")
      .lean(),
    ProfileVerification.find({
      userId: { $in: userIds },
      status: "approved",
    }).distinct("userId"),
  ]);

  const approvedIdSet = new Set(approvedVerifications.map(String));
  const userById = new Map(users.map((user) => [String(user._id), user]));
  const photoByUser = new Map(photos.map((photo) => [String(photo.userId), photo]));

  return profiles.map((profile) => {
    const key = String(profile.userId);
    const user = userById.get(key);
    const photo = photoByUser.get(key);

    const primaryPhoto =
      photo?.visibility === VISIBILITY.PUBLIC
        ? photo.url
        : Array.isArray(profile.images) && profile.images.length > 0
          ? profile.images[0]
          : null;

    return {
      userId: profile.userId,
      profileId: profile._id,
      fullName: user?.fullName || "Member",
      isVerified: user?.isVerified ?? false,
      isIdVerified: Boolean(user?.isIdVerified || approvedIdSet.has(key)),
      isAgeVerified: Boolean(user?.isAgeVerified || approvedIdSet.has(key)),
      lastActiveAt: user?.lastActiveAt || null,
      gender: profile.gender || user?.gender,
      photoUrl: primaryPhoto,
      images: Array.isArray(profile.images) ? profile.images : [],
      age: calculateAge(profile.dateOfBirth),
      dateOfBirth: profile.dateOfBirth,
      heightCm: profile.heightCm,
      maritalStatus: profile.maritalStatus,
      professionTitle: profile.professionTitle || null,
      educationLevel: profile.educationLevel || null,
      religion: profile.religion,
      faith: profile.faith || profile.sect || [],
      sect: profile.faith || profile.sect || [],
      city: profile.city || null,
      country: profile.country || "Bangladesh",
      completeness: profile.completeness,
      publishedAt: profile.publishedAt || profile.createdAt,
    };
  });
};

/** Everyone this viewer must never be shown: blocks, and themselves. */
const hiddenFrom = async (userId) => {
  const blocked = await getBlockedUserIds(userId);
  return [...blocked, String(userId)];
};

/** GET /api/v1/profiles/search */
const searchProfiles = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination(req.query);

  const filter = buildSearchFilter(req.query, { viewerGender: req.user.gender });
  filter.userId = { $nin: await hiddenFrom(req.user._id) };

  // verifiedOnly filters on the account, not the profile, so it is resolved to
  // a list of ids first rather than joined on every row.
  if (req.query.verifiedOnly === "true") {
    filter.userId.$in = await User.find({
      isVerified: true,
      accountStatus: ACCOUNT_STATUS.ACTIVE,
    }).distinct("_id");
  }

  const [profiles, totalCount] = await Promise.all([
    Profile.find(filter).sort(pickSort(req.query.sort)).skip(skip).limit(limit).lean(),
    Profile.countDocuments(filter),
  ]);

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        profiles: await toCards(profiles),
        pagination: buildPaginationMeta({ page, limit, totalCount }),
      },
      "Search results"
    )
  );
});

/**
 * GET /api/v1/profiles/recommendations
 *
 * The member's saved preference, applied as a filter, minus everyone they have
 * already answered. Ranked by completeness: a half-filled profile is the one
 * nobody replies to, and showing it first wastes the only screen that matters.
 *
 * ponytail: a filter and a sort, not a scoring model. Good enough until there
 * is enough behaviour data to learn from - and a scorer with nothing to learn
 * from is just these weights with more code around them.
 */
const getRecommendations = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination(req.query);

  const preference = await PartnerPreference.findOne({ userId: req.user._id }).lean();

  const filter = {
    ...preferenceToFilter(preference),
    ...buildSearchFilter({}, { viewerGender: req.user.gender }),
  };

  // Already liked is already answered - showing them again is the single most
  // annoying thing a recommender does.
  const answered = await Like.find({ fromUserId: req.user._id }).distinct("toUserId");

  filter.userId = {
    $nin: [...(await hiddenFrom(req.user._id)), ...answered.map(String)],
  };

  if (preference?.verifiedOnly) {
    const verified = await User.find({ isVerified: true }).distinct("_id");
    filter.userId = { ...filter.userId, $in: verified };
  }

  const [profiles, totalCount] = await Promise.all([
    Profile.find(filter)
      .sort({ completeness: -1, publishedAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Profile.countDocuments(filter),
  ]);

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        profiles: await toCards(profiles),
        pagination: buildPaginationMeta({ page, limit, totalCount }),
        usedPreference: Boolean(preference),
      },
      "Recommended for you"
    )
  );
});

/**
 * GET /api/v1/profiles/:userId
 *
 * A published profile, filtered to what this viewer may see, and the visit is
 * recorded. A blocked pair gets a 404 rather than a 403: a 403 confirms the
 * account exists, which is exactly what somebody who has just been blocked
 * would like to know.
 */
const getPublicProfile = asyncHandler(async (req, res) => {
  const { userId } = req.params;
  const viewerId = req.user._id;

  let [user, profile] = await Promise.all([
    User.findById(userId).select("fullName phone email gender isVerified lastActiveAt accountStatus"),
    Profile.findOne({ userId }),
  ]);

  // Support frontend passing profile._id as well as user._id
  if (!user && !profile) {
    profile = await Profile.findById(userId);
    if (profile) {
      user = await User.findById(profile.userId).select("fullName phone email gender isVerified lastActiveAt accountStatus");
    }
  }

  const targetUserId = user?._id || profile?.userId;
  const isOwner = String(targetUserId) === String(viewerId);

  const isBlocked = !isOwner && targetUserId && (await hiddenFrom(viewerId)).includes(String(targetUserId));
  if (isBlocked) {
    if (req.query.allowLocked === "true") {
      return res.status(200).json(
        new ApiResponse(
          200,
          {
            userId: String(targetUserId),
            fullName: "Member",
            gender: user?.gender || "unknown",
            age: null,
            country: profile?.country || "Bangladesh",
            city: null,
            isVerified: false,
            primaryPhoto: null,
            photos: [],
            images: [],
            access: {
              level: "locked",
              reason: "BLOCKED",
              unlockable: false,
              lockedSections: [
                "photos",
                "aboutMe",
                "marriageIntentions",
                "partnerPreference",
                "aboutYou",
                "lifestyle",
                "family",
                "education",
                "profession",
              ],
            },
            hasLiked: false,
            matchId: null,
          },
          "Profile locked"
        )
      );
    }

    const { Block } = await import("../models/block.model.js");
    const callerBlocked = await Block.exists({ blockerId: viewerId, blockedUserId: targetUserId });
    if (callerBlocked) {
      throw new ApiError(403, "You have blocked this member", [], "BLOCKED");
    }
    throw new ApiError(404, "Profile not found", [], "PROFILE_NOT_FOUND");
  }

  if (!user || !profile || user.accountStatus !== ACCOUNT_STATUS.ACTIVE) {
    throw new ApiError(404, "Profile not found");
  }

  const match = isOwner
    ? null
    : await Match.findOne({ users: { $all: [viewerId, targetUserId] }, status: "active" });

  const isMatch = Boolean(match);

  // Owners and active matches can always view the profile; others require published & discoverable
  if (
    !isOwner &&
    !isMatch &&
    (profile.profileStatus !== PROFILE_STATUS.PUBLISHED || !profile.isDiscoverable)
  ) {
    throw new ApiError(404, "Profile not found");
  }

  const [photos, education, profession, family, entitlements] = await Promise.all([
    ProfilePhoto.find({ userId: targetUserId }).sort({ isPrimary: -1, createdAt: 1 }),
    Education.find({ userId: targetUserId }).sort({ yearOfPassing: -1 }).lean(),
    Profession.find({ userId: targetUserId }).sort({ isCurrent: -1 }),
    Family.findOne({ userId: targetUserId }).lean(),
    getEntitlements(viewerId),
  ]);

  // Recorded after the profile was found, so a 404 leaves no trace, and upserted
  // on the pair so scrolling back and forth writes one row, not one a second.
  // BE-5: Respect ?source=feed query param
  const source = req.query.source === "feed" ? "feed" : req.query.source || "deck";
  if (!isOwner && targetUserId) {
    await ProfileView.updateOne(
      { viewerId, profileOwnerId: targetUserId },
      { $set: { viewedAt: new Date(), source }, $inc: { viewCount: 1 } },
      { upsert: true }
    ).catch(() => { });
  }

  const payload = buildPublicProfile({
    user,
    profile,
    photos: visiblePhotos(photos, { isOwner, isMatch }),
    education,
    profession,
    family,
    isMatch,
    canSeeContactDetails: entitlements.canSeeContactDetails,
  });

  // Access contract (§13 & BE-4): Determine viewer access and withhold locked data
  let access = {
    level: "full",
    reason: null,
    unlockable: false,
    lockedSections: [],
  };

  if (req.query.accessLevel === "locked" || req.query.reason === "PREMIUM_REQUIRED") {
    access = {
      level: "locked",
      reason: req.query.reason || "PREMIUM_REQUIRED",
      unlockable: true,
      lockedSections: ["photos", "aboutMe", "marriageIntentions", "partnerPreference", "aboutYou", "lifestyle"],
    };
    payload.marriageIntentions = null;
    payload.partnerPreference = null;
    payload.aboutYou = null;
    payload.aboutMe = null;
    payload.lifestyle = null;
    payload.photos = [];
    payload.images = [];
    payload.primaryPhoto = null;
    if (payload.profile) {
      payload.profile.marriageIntentions = null;
      payload.profile.partnerPreference = null;
      payload.profile.aboutYou = null;
      payload.profile.aboutMe = null;
      payload.profile.lifestyle = null;
      payload.profile.photos = [];
      payload.profile.images = [];
    }
  } else if (!isOwner && !isMatch) {
    const viewerGender = req.user.gender || (await Profile.findOne({ userId: viewerId }).select("gender"))?.gender;
    const targetGender = user?.gender || profile?.gender;

    if (viewerGender && targetGender && viewerGender.toLowerCase() === targetGender.toLowerCase()) {
      access = {
        level: "partial",
        reason: "NOT_ELIGIBLE",
        unlockable: false,
        lockedSections: ["photos", "marriageIntentions", "partnerPreference", "aboutYou"],
      };
      // Withhold locked data on server
      payload.marriageIntentions = null;
      payload.partnerPreference = null;
      payload.aboutYou = null;
      payload.photos = [];
      payload.images = [];
      payload.primaryPhoto = null;
      if (payload.profile) {
        payload.profile.marriageIntentions = null;
        payload.profile.partnerPreference = null;
        payload.profile.aboutYou = null;
        payload.profile.photos = [];
        payload.profile.images = [];
      }
    }
  }

  // What the button on the card should say
  const liked = isOwner
    ? null
    : await Like.findOne({ fromUserId: viewerId, toUserId: targetUserId }).lean();

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        { ...payload, access, hasLiked: Boolean(liked), matchId: match?._id ?? null },
        "Profile"
      )
    );
});

/**
 * GET /api/v1/profiles/batch?ids=a,b,c
 * Batch endpoint to retrieve multiple full profile details in one call
 */
const getBatchProfiles = asyncHandler(async (req, res) => {
  const viewerId = req.user._id;
  const rawIds = req.query.ids || req.query.userIds || "";
  const idsList = String(rawIds)
    .split(",")
    .map((s) => s.trim())
    .filter((id) => mongoose.isValidObjectId(id));

  if (!idsList.length) {
    return res
      .status(200)
      .json(new ApiResponse(200, { profiles: [], total: 0 }, "No profile IDs provided"));
  }

  const blocked = await hiddenFrom(viewerId);
  const allowedIds = idsList.filter((id) => !blocked.includes(String(id)));

  const [profiles, users, allPhotos, matches, viewerProfile, approvedVerifications] = await Promise.all([
    Profile.find({
      $or: [{ userId: { $in: allowedIds } }, { _id: { $in: allowedIds } }],
    }).lean(),
    User.find({
      $or: [{ _id: { $in: allowedIds } }],
      accountStatus: ACCOUNT_STATUS.ACTIVE,
    })
      .select("fullName phone email isVerified lastActiveAt accountStatus gender isAgeVerified isIdVerified")
      .lean(),
    ProfilePhoto.find({
      userId: { $in: allowedIds },
      isApproved: true,
    })
      .sort({ isPrimary: -1, createdAt: 1 })
      .lean(),
    Match.find({
      users: viewerId,
      status: "active",
    })
      .select("users")
      .lean(),
    Profile.findOne({ userId: viewerId }).lean(),
    ProfileVerification.find({
      userId: { $in: allowedIds },
      status: "approved",
    }).distinct("userId"),
  ]);

  const approvedIdSet = new Set(approvedVerifications.map(String));

  const activeMatchedUsers = new Set(
    matches.flatMap((m) => (m.users || []).map(String).filter((id) => id !== String(viewerId)))
  );

  const userMap = new Map(users.map((u) => [String(u._id), u]));
  const photoMap = new Map();
  for (const p of allPhotos) {
    const uid = String(p.userId);
    if (!photoMap.has(uid)) photoMap.set(uid, []);
    photoMap.get(uid).push(p);
  }

  const viewerCoords = viewerProfile?.location?.coordinates || null;

  const result = profiles.map((p) => {
    const uid = String(p.userId);
    const u = userMap.get(uid);
    const photos = photoMap.get(uid) || [];
    const isMatch = activeMatchedUsers.has(uid);

    return {
      userId: p.userId,
      profileId: p._id,
      fullName: u?.fullName || "Member",
      isVerified: Boolean(u?.isVerified),
      lastActiveAt: u?.lastActiveAt || null,
      gender: p.gender || u?.gender,
      dateOfBirth: p.dateOfBirth,
      age: calculateAge(p.dateOfBirth),
      heightCm: p.heightCm || null,
      maritalStatus: p.maritalStatus || "never_married",
      educationLevel: p.educationLevel || "",
      professionTitle: p.professionTitle || "",
      religion: p.religion,
      faith: p.faith || [],
      city: p.city || null,
      country: p.country || "Bangladesh",
      location: p.location || null,
      aboutMe: p.aboutMe || "",
      marriageIntentions: p.marriageIntentions || {},
      aboutYou: p.aboutYou || {},
      religiousPractices: p.religiousPractices || [],
      languages: p.languages || [],
      motherTongue: p.motherTongue || [],
      personalityTraits: p.personalityTraits || [],
      grewUpIn: p.grewUpIn || [],
      nationality: p.nationality || [],
      lifestyle: p.lifestyle || {},
      faceVerification: p.faceVerification || { isFaceVerified: false },
      isFaceVerified: Boolean(p.faceVerification?.isFaceVerified),
      isAgeVerified: Boolean(u?.isAgeVerified || approvedIdSet.has(uid)),
      isIdVerified: Boolean(u?.isIdVerified || approvedIdSet.has(uid)),
      isPremium: Boolean(u?.isPremium || false),
      images: Array.isArray(p.images) && p.images.length > 0 ? p.images : photos.map((ph) => ph.url),
      photos: visiblePhotos(photos, { isOwner: false, isMatch }),
      completeness: p.completeness || 0,
    };
  });

  return res.status(200).json(
    new ApiResponse(200, { profiles: result, total: result.length }, "Batch profiles fetched")
  );
});

/**
 * GET /api/v1/profiles/me/viewers - who looked at me.
 *
 * Free members are told the number and not the names. The count is the part
 * that is true either way, and hiding it entirely makes the upgrade look like a
 * guess rather than an offer.
 */
const getMyViewers = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination(req.query);

  const filter = {
    profileOwnerId: req.user._id,
    viewerId: { $nin: await getBlockedUserIds(req.user._id) },
  };

  const totalCount = await ProfileView.countDocuments(filter);
  const entitlements = await getEntitlements(req.user._id);

  if (!entitlements.canSeeWhoLikedMe) {
    return res
      .status(200)
      .json(
        new ApiResponse(
          200,
          { viewers: [], totalCount, locked: true },
          `${totalCount} people viewed your profile. Upgrade to see who.`
        )
      );
  }

  const views = await ProfileView.find(filter)
    .sort({ viewedAt: -1 })
    .skip(skip)
    .limit(limit)
    .populate("viewerId", "fullName isVerified")
    .lean();

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        viewers: views,
        locked: false,
        pagination: buildPaginationMeta({ page, limit, totalCount }),
      },
      "Who viewed your profile"
    )
  );
});

/**
 * GET /api/v1/profiles/me/viewed - profiles this member has looked at.
 *
 * Their own history, so nothing is gated: the paid feature is finding out who
 * looked at *you*, not remembering who you looked at. One row per profile with
 * the latest visit, because that is how the view is recorded - see the note on
 * the ProfileView schema.
 */
const getMyViewed = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination(req.query);

  const filter = {
    viewerId: req.user._id,
    // Somebody they have since blocked is not a profile they can open again
    profileOwnerId: { $nin: await getBlockedUserIds(req.user._id) },
  };

  const [views, totalCount] = await Promise.all([
    ProfileView.find(filter)
      .sort({ viewedAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate("profileOwnerId", "fullName isVerified lastActiveAt")
      .lean(),
    ProfileView.countDocuments(filter),
  ]);

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        { views, pagination: buildPaginationMeta({ page, limit, totalCount }) },
        "Profiles you viewed"
      )
    );
});

/**
 * DELETE /api/v1/profiles/me/viewed - clear that history.
 *
 * Only their own side. The rows are also what the other person's "who viewed
 * me" reads, so this genuinely removes the visit from both - which is the
 * honest reading of a member asking to clear it.
 */
const clearMyViewed = asyncHandler(async (req, res) => {
  const { deletedCount } = await ProfileView.deleteMany({ viewerId: req.user._id });

  return res
    .status(200)
    .json(new ApiResponse(200, { removed: deletedCount }, "History cleared"));
});

/**
 * FEED 1: GET /api/v1/profiles/feed/liked-similar
 * Profiles similar to candidates the user has liked
 */
const getLikedSimilar = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination(req.query);
  const hidden = await hiddenFrom(req.user._id);

  // Recent likes sent by user
  const recentLikes = await Like.find({ fromUserId: req.user._id })
    .sort({ createdAt: -1 })
    .limit(20)
    .lean();

  const likedUserIds = recentLikes.map((l) => l.toUserId);

  let similarFilter = {};
  if (likedUserIds.length > 0) {
    const likedProfiles = await Profile.find({ userId: { $in: likedUserIds } }).lean();
    const sects = [...new Set(likedProfiles.map((p) => p.faith || p.sect).filter(Boolean))];
    const religions = [...new Set(likedProfiles.map((p) => p.religion).filter(Boolean))];
    const cities = [...new Set(likedProfiles.map((p) => p.city).filter(Boolean))];
    const educations = [...new Set(likedProfiles.map((p) => p.educationLevel).filter(Boolean))];

    const orClauses = [];
    if (sects.length) orClauses.push({ faith: { $in: sects } });
    if (cities.length) orClauses.push({ city: { $in: cities } });
    if (educations.length) orClauses.push({ educationLevel: { $in: educations } });
    if (religions.length) orClauses.push({ religion: { $in: religions } });

    if (orClauses.length > 0) {
      similarFilter.$or = orClauses;
    }
  }

  const viewerGender = req.user.gender;
  const targetGender = viewerGender === "male" ? "female" : "male";

  const filter = {
    gender: targetGender,
    profileStatus: PROFILE_STATUS.PUBLISHED,
    isDiscoverable: true,
    userId: { $nin: [...hidden, ...likedUserIds.map(String)] },
    ...similarFilter,
  };

  const [profiles, totalCount] = await Promise.all([
    Profile.find(filter)
      .sort({ completeness: -1, publishedAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Profile.countDocuments(filter),
  ]);

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        profiles: await toCards(profiles),
        pagination: buildPaginationMeta({ page, limit, totalCount }),
        tag: "Liked Similar",
      },
      "Profiles similar to those you liked"
    )
  );
});

/**
 * FEED 2: GET /api/v1/profiles/feed/second-look
 * "Take a Second Look": Profiles you passed on, but who liked you back!
 * User requirement: "if i pass one profile, but opposite like me then it's called take a second look."
 */
const getSecondLook = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination(req.query);
  const hidden = await hiddenFrom(req.user._id);

  // 1. Find all users passed by the current user
  const passedRecords = await Pass.find({ passerId: req.user._id })
    .sort({ createdAt: -1 })
    .lean();

  const passedUserIds = passedRecords.map((p) => String(p.passedUserId));

  if (!passedUserIds.length) {
    return res.status(200).json(
      new ApiResponse(
        200,
        { profiles: [], pagination: buildPaginationMeta({ page, limit, totalCount: 0 }), tag: "Second Look" },
        "No passed profiles found"
      )
    );
  }

  // 2. Filter to those passed users who LIKED the current user (status not withdrawn)
  const whoLikedMe = await Like.find({
    fromUserId: { $in: passedUserIds },
    toUserId: req.user._id,
    status: { $ne: "withdrawn" },
  })
    .sort({ createdAt: -1 })
    .lean();

  const whoLikedMeIds = whoLikedMe.map((l) => String(l.fromUserId));

  if (!whoLikedMeIds.length) {
    return res.status(200).json(
      new ApiResponse(
        200,
        { profiles: [], pagination: buildPaginationMeta({ page, limit, totalCount: 0 }), tag: "Second Look" },
        "No passed profiles who liked you back"
      )
    );
  }

  const likeMap = new Map(whoLikedMe.map((l) => [String(l.fromUserId), l.createdAt]));

  const filter = {
    userId: { $in: whoLikedMeIds, $nin: hidden },
    profileStatus: PROFILE_STATUS.PUBLISHED,
    isDiscoverable: true,
  };

  const totalCount = await Profile.countDocuments(filter);
  const profiles = await Profile.find(filter)
    .skip(skip)
    .limit(limit)
    .lean();

  const cards = await toCards(profiles);
  const enhancedCards = cards.map((card) => ({
    ...card,
    theyLikedYou: true,
    likedAt: likeMap.get(String(card.userId)) || null,
  }));

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        profiles: enhancedCards,
        pagination: buildPaginationMeta({ page, limit, totalCount }),
        tag: "Second Look",
      },
      "Second Look profiles - members you passed on who liked you"
    )
  );
});

/**
 * FEED: GET /api/v1/profiles/feed/passed
 * "Passed Profiles": All profiles the current user passed on WITHOUT any condition
 * User requirement: "another one is, i passed that profile, need get controller- without condition"
 */
const getPassedProfiles = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination(req.query);
  const hidden = await hiddenFrom(req.user._id);

  const filter = {
    passerId: req.user._id,
    passedUserId: { $nin: hidden },
  };

  const totalCount = await Pass.countDocuments(filter);
  const passedRecords = await Pass.find(filter)
    .sort({ createdAt: -1 })
    .skip(skip)
    .limit(limit)
    .lean();

  if (!passedRecords.length) {
    return res.status(200).json(
      new ApiResponse(
        200,
        { profiles: [], pagination: buildPaginationMeta({ page, limit, totalCount: 0 }), tag: "Passed Profiles" },
        "No passed profiles"
      )
    );
  }

  const passedIds = passedRecords.map((p) => p.passedUserId);
  const passMap = new Map(passedRecords.map((p) => [String(p.passedUserId), p.createdAt]));

  const profiles = await Profile.find({
    userId: { $in: passedIds },
    profileStatus: PROFILE_STATUS.PUBLISHED,
  }).lean();

  const profileMap = new Map(profiles.map((p) => [String(p.userId), p]));
  const orderedProfiles = passedIds
    .map((id) => profileMap.get(String(id)))
    .filter(Boolean);

  const cards = await toCards(orderedProfiles);
  const enrichedCards = cards.map((c) => ({
    ...c,
    passedAt: passMap.get(String(c.userId)) || null,
  }));

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        profiles: enrichedCards,
        pagination: buildPaginationMeta({ page, limit, totalCount }),
        tag: "Passed Profiles",
      },
      "Profiles you passed on"
    )
  );
});

/**
 * FEED 3: GET /api/v1/profiles/feed/live
 * Currently available members (active recently within last 30 minutes)
 */
const getLiveUsers = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination(req.query);
  const hidden = await hiddenFrom(req.user._id);

  const targetGender = req.user.gender === "male" ? "female" : "male";
  const recentThreshold = new Date(Date.now() - 30 * 60 * 1000); // 30 minutes

  const activeUserIds = await User.find({
    gender: targetGender,
    accountStatus: ACCOUNT_STATUS.ACTIVE,
    lastActiveAt: { $gte: recentThreshold },
    _id: { $nin: hidden },
  })
    .sort({ lastActiveAt: -1 })
    .distinct("_id");

  const filter = {
    userId: { $in: activeUserIds },
    profileStatus: PROFILE_STATUS.PUBLISHED,
    isDiscoverable: true,
  };

  const [profiles, totalCount] = await Promise.all([
    Profile.find(filter)
      .sort({ publishedAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Profile.countDocuments(filter),
  ]);

  const cards = await toCards(profiles);
  const liveCards = cards.map((c) => ({ ...c, isLive: true }));

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        profiles: liveCards,
        pagination: buildPaginationMeta({ page, limit, totalCount }),
        tag: "Currently Available",
      },
      "Currently available members"
    )
  );
});

/**
 * FEED 4: GET /api/v1/profiles/feed/visited-you
 * Profiles of users who visited your profile
 * User requirement: "api for view profile that means visited you."
 */
const getVisitedYou = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination(req.query);
  const hidden = await hiddenFrom(req.user._id);

  const filter = {
    profileOwnerId: req.user._id,
    viewerId: { $nin: hidden },
  };

  const totalCount = await ProfileView.countDocuments(filter);

  const views = await ProfileView.find(filter)
    .sort({ viewedAt: -1 })
    .skip(skip)
    .limit(limit)
    .lean();

  if (!views.length) {
    return res.status(200).json(
      new ApiResponse(
        200,
        { profiles: [], pagination: buildPaginationMeta({ page, limit, totalCount: 0 }), tag: "Visited You" },
        "No visitors yet"
      )
    );
  }

  const viewerIds = views.map((v) => v.viewerId);
  const viewMap = new Map(
    views.map((v) => [String(v.viewerId), { viewedAt: v.viewedAt, viewCount: v.viewCount }])
  );

  const profiles = await Profile.find({
    userId: { $in: viewerIds },
  }).lean();

  const profileMap = new Map(profiles.map((p) => [String(p.userId), p]));
  const orderedProfiles = viewerIds
    .map((id) => profileMap.get(String(id)))
    .filter(Boolean);

  const cards = await toCards(orderedProfiles);
  const enriched = cards.map((c) => {
    const meta = viewMap.get(String(c.userId));
    return {
      ...c,
      viewedAt: meta?.viewedAt || null,
      viewCount: meta?.viewCount || 1,
    };
  });

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        profiles: enriched,
        pagination: buildPaginationMeta({ page, limit, totalCount }),
        tag: "Visited You",
      },
      "Members who visited your profile"
    )
  );
});

/**
 * FEED 5: GET /api/v1/profiles/feed/just-joined
 * Profiles of members who joined recently AND match the viewer's preferences
 * User requirement: "(just join ) it's means newly join but that matches me."
 */
const getJustJoined = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination(req.query);
  const hidden = await hiddenFrom(req.user._id);
  const targetGender = req.user.gender === "male" ? "female" : "male";

  const days = Number(req.query.days) || 14;
  const recentCutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  // 1. Fetch user's partner preference
  const preference = await PartnerPreference.findOne({ userId: req.user._id }).lean();

  // 2. Exclude already answered (liked or passed)
  const [likedIds, passedIds] = await Promise.all([
    Like.find({ fromUserId: req.user._id }).distinct("toUserId"),
    Pass.find({ passerId: req.user._id }).distinct("passedUserId"),
  ]);

  const excludeIds = new Set([
    ...hidden,
    ...likedIds.map(String),
    ...passedIds.map(String),
  ]);

  // 3. Build preference matching filter
  const preferenceFilter = preferenceToFilter(preference);

  const filter = {
    ...preferenceFilter,
    gender: targetGender,
    profileStatus: PROFILE_STATUS.PUBLISHED,
    isDiscoverable: true,
    userId: { $nin: Array.from(excludeIds) },
    createdAt: { $gte: recentCutoff },
  };

  if (preference?.verifiedOnly) {
    const verified = await User.find({
      isVerified: true,
      accountStatus: ACCOUNT_STATUS.ACTIVE,
    }).distinct("_id");
    filter.userId = { ...filter.userId, $in: verified };
  }

  const [profiles, totalCount] = await Promise.all([
    Profile.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Profile.countDocuments(filter),
  ]);

  const cards = await toCards(profiles);

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        profiles: cards,
        pagination: buildPaginationMeta({ page, limit, totalCount }),
        tag: "Just Joined",
        matchedPreference: Boolean(preference),
        daysFilter: days,
      },
      "Recently joined members matching your preferences"
    )
  );
});

/**
 * FEED 6: GET /api/v1/profiles/feed/near-you
 * Profiles of members geographically close and active near you
 * User requirement: "loti, log (active near you) based on my location (lati, log)"
 */
const getNearYou = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination(req.query);
  const hidden = await hiddenFrom(req.user._id);

  // Determine viewer and target gender
  const viewerUser = await User.findById(req.user._id).select("gender").lean();
  const myProfile = await Profile.findOne({ userId: req.user._id }).lean();
  const viewerGender = req.user.gender || viewerUser?.gender || myProfile?.gender || "male";
  const targetGender = req.query.gender || (viewerGender === "male" ? "female" : "male");

  // 1. Resolve viewer coordinates: Check all common query aliases (latitude, longitude)
  const queryLat = req.query.latitude;
  const queryLon = req.query.longitude;

  let viewerCoords = null;
  if (queryLat !== undefined && queryLon !== undefined) {
    const [pLat, pLon] = parseCoords({ latitude: queryLat, longitude: queryLon });
    if (pLat !== null && pLon !== null) {
      viewerCoords = [pLat, pLon];
    }
  }

  if (!viewerCoords && myProfile?.location) {
    viewerCoords = parseCoords(myProfile.location);
  }

  const maxRadiusKm = Number(req.query.radiusKm || req.query.distance) || 50;

  // 2. Query target gender profiles (excluding hidden/self)
  const filter = {
    gender: targetGender,
    userId: { $nin: hidden },
  };

  // If published profiles exist, prioritize published; otherwise don't lock out pending in testing
  const publishedCount = await Profile.countDocuments({ ...filter, profileStatus: PROFILE_STATUS.PUBLISHED });
  if (publishedCount > 0) {
    filter.profileStatus = PROFILE_STATUS.PUBLISHED;
  }

  const allCandidateProfiles = await Profile.find(filter).lean();

  if (!allCandidateProfiles.length) {
    return res.status(200).json(
      new ApiResponse(
        200,
        {
          profiles: [],
          pagination: buildPaginationMeta({ page, limit, totalCount: 0 }),
          tag: "Active Near You",
          viewerCoordinates: viewerCoords ? { latitude: viewerCoords[0], longitude: viewerCoords[1] } : null,
          radiusKm: maxRadiusKm,
        },
        "No nearby profiles found"
      )
    );
  }

  // 3. Batch fetch active status and lastActiveAt for candidates
  const candidateUserIds = allCandidateProfiles.map((p) => p.userId);
  const users = await User.find({
    _id: { $in: candidateUserIds },
    accountStatus: ACCOUNT_STATUS.ACTIVE,
  })
    .select("_id lastActiveAt fullName")
    .lean();

  const userMap = new Map(users.map((u) => [String(u._id), u]));

  // 4. Calculate distance in km and activity timestamp
  let candidatesWithDistance = allCandidateProfiles
    .filter((p) => userMap.has(String(p.userId))) // Ensure user account is active
    .map((p) => {
      const u = userMap.get(String(p.userId));
      const candidateCoords = p.location ? parseCoords(p.location) : [null, null];
      const hasCoords = candidateCoords[0] !== null && candidateCoords[1] !== null;

      const distanceKm =
        viewerCoords && viewerCoords[0] !== null && hasCoords
          ? calculateDistanceKm(viewerCoords, candidateCoords)
          : null;

      return {
        profile: p,
        user: u,
        distanceKm,
        lastActiveAt: u?.lastActiveAt || null,
      };
    });

  // 5. Filter within radius if viewerCoords provided
  if (viewerCoords && viewerCoords[0] !== null) {
    const withinRadius = candidatesWithDistance.filter(
      (c) => c.distanceKm !== null && c.distanceKm <= maxRadiusKm
    );
    // If profiles exist within the specific radius, use them. Otherwise, fall back to sorted proximity
    if (withinRadius.length > 0) {
      candidatesWithDistance = withinRadius;
    }

    // Sort by proximity first, then activity
    candidatesWithDistance.sort((a, b) => {
      if (a.distanceKm !== null && b.distanceKm !== null) {
        if (a.distanceKm !== b.distanceKm) return a.distanceKm - b.distanceKm;
      } else if (a.distanceKm !== null) {
        return -1;
      } else if (b.distanceKm !== null) {
        return 1;
      }
      return new Date(b.lastActiveAt || 0) - new Date(a.lastActiveAt || 0);
    });
  } else {
    // If no coordinates provided, sort by most recent activity
    candidatesWithDistance.sort(
      (a, b) => new Date(b.lastActiveAt || 0) - new Date(a.lastActiveAt || 0)
    );
  }

  const totalCount = candidatesWithDistance.length;
  const paginatedSlice = candidatesWithDistance.slice(skip, skip + limit);

  const cards = await toCards(paginatedSlice.map((c) => c.profile));

  const distanceMap = new Map(
    paginatedSlice.map((c) => [String(c.profile.userId), c.distanceKm])
  );

  const enrichedCards = cards.map((c) => ({
    ...c,
    distanceKm: distanceMap.get(String(c.userId)) ?? null,
  }));

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        profiles: enrichedCards,
        pagination: buildPaginationMeta({ page, limit, totalCount }),
        tag: "Active Near You",
        viewerCoordinates: viewerCoords
          ? { latitude: viewerCoords[0], longitude: viewerCoords[1] }
          : null,
        radiusKm: maxRadiusKm,
      },
      "Members active near your location"
    )
  );
});

/**
 * FEED 7: GET /api/v1/profiles/feed/currently-available
 * Members with at least one free chat slot, nearest first, then farther out.
 * Slot rule matches chat.controllers.js: active = not archived by them,
 * limit = 10 (Gold) or 5. No radius cutoff: distance only orders the list.
 * Who may actually chat with them is a later step; this only lists.
 */
const getCurrentlyAvailable = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination(req.query);
  const hidden = await hiddenFrom(req.user._id);

  const [viewerUser, myProfile] = await Promise.all([
    User.findById(req.user._id).select("gender").lean(),
    Profile.findOne({ userId: req.user._id }).lean(),
  ]);
  const viewerGender = req.user.gender || viewerUser?.gender || myProfile?.gender || "male";
  const targetGender = viewerGender === "male" ? "female" : "male";

  let viewerCoords = null;
  if (req.query.latitude !== undefined && req.query.longitude !== undefined) {
    const [lat, lon] = parseCoords({ latitude: req.query.latitude, longitude: req.query.longitude });
    if (lat !== null && lon !== null) viewerCoords = [lat, lon];
  }
  if (!viewerCoords && myProfile?.location) {
    const c = parseCoords(myProfile.location);
    if (c[0] !== null && c[1] !== null) viewerCoords = c;
  }

  // Already passed, or already chatting with: nothing new to offer
  const [passedIds, myConvos] = await Promise.all([
    Pass.find({ passerId: req.user._id }).distinct("passedUserId"),
    Conversation.find({ participants: req.user._id }).select("participants").lean(),
  ]);
  const chattingIds = myConvos.flatMap((c) => c.participants.map(String));
  const exclude = [...new Set([...hidden, ...passedIds.map(String), ...chattingIds])];

  const activeSince = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const users = await User.find({
    gender: targetGender,
    accountStatus: ACCOUNT_STATUS.ACTIVE,
    lastActiveAt: { $gte: activeSince },
    _id: { $nin: exclude },
  })
    .select("_id lastActiveAt")
    .lean();

  const profileFilter = {
    userId: { $in: users.map((u) => u._id) },
    profileStatus: PROFILE_STATUS.PUBLISHED,
    isDiscoverable: true,
  };
  if (myProfile?.religion) profileFilter.religion = myProfile.religion;
  const candidates = users.length ? await Profile.find(profileFilter).lean() : [];

  // Free-slot check: one aggregate for counts, one query for Gold members
  const ids = candidates.map((p) => p.userId);
  const [counts, gold] = ids.length
    ? await Promise.all([
        Conversation.aggregate([
          { $match: { participants: { $in: ids } } },
          { $unwind: "$participants" },
          { $match: { participants: { $in: ids } } },
          { $match: { $expr: { $not: [{ $in: ["$participants", "$archivedBy"] }] } } },
          { $group: { _id: "$participants", n: { $sum: 1 } } },
        ]),
        Subscription.find({ userId: { $in: ids }, status: "active", endsAt: { $gt: new Date() } }).distinct("userId"),
      ])
    : [[], []];
  const used = new Map(counts.map((c) => [String(c._id), c.n]));
  const goldSet = new Set(gold.map(String));
  const lastActive = new Map(users.map((u) => [String(u._id), u.lastActiveAt]));

  const available = candidates
    .filter((p) => (used.get(String(p.userId)) || 0) < (goldSet.has(String(p.userId)) ? 10 : 5))
    .map((p) => {
      const c = p.location ? parseCoords(p.location) : [null, null];
      const distanceKm =
        viewerCoords && c[0] !== null && c[1] !== null ? calculateDistanceKm(viewerCoords, c) : null;
      return { profile: p, distanceKm, lastActiveAt: lastActive.get(String(p.userId)) };
    })
    // Nearest first; unknown distance last; ties by most recently active
    .sort((a, b) => {
      if (a.distanceKm !== b.distanceKm) {
        if (a.distanceKm === null) return 1;
        if (b.distanceKm === null) return -1;
        return a.distanceKm - b.distanceKm;
      }
      return new Date(b.lastActiveAt || 0) - new Date(a.lastActiveAt || 0);
    });

  const pageRows = available.slice(skip, skip + limit);
  const cards = await toCards(pageRows.map((r) => r.profile));
  const distById = new Map(pageRows.map((r) => [String(r.profile.userId), r.distanceKm]));

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        profiles: cards.map((c) => ({ ...c, distanceKm: distById.get(String(c.userId)) ?? null })),
        pagination: buildPaginationMeta({ page, limit, totalCount: available.length }),
        tag: "Currently Available",
        viewerCoordinates: viewerCoords ? { latitude: viewerCoords[0], longitude: viewerCoords[1] } : null,
      },
      "Currently available"
    )
  );
});

export {
  searchProfiles,
  getRecommendations,
  getPublicProfile,
  getMyViewers,
  getMyViewed,
  clearMyViewed,
  getLikedSimilar,
  getSecondLook,
  getPassedProfiles,
  getLiveUsers,
  getVisitedYou,
  getJustJoined,
  getNearYou,
  getCurrentlyAvailable,
  getBatchProfiles,
};
