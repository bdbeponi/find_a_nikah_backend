import { asyncHandler } from "../utils/asyncHandler.js";
import { ApiError } from "../utils/apiError.js";
import { ApiResponse } from "../utils/apiResponse.js";
import { User } from "../models/user.model.js";
import { Profile } from "../models/profile.model.js";
import { Like } from "../models/like.model.js";
import { Pass } from "../models/pass.model.js";
import { Match } from "../models/match.model.js";
import { ProfilePhoto } from "../models/profilePhoto.model.js";
import { ProfileVerification } from "../models/profileVerification.model.js";
import { PartnerPreference } from "../models/partnerPreference.model.js";
import { Conversation } from "../models/conversation.model.js";
import { Message } from "../models/message.model.js";
import { Subscription } from "../models/subscription.model.js";
import { getBlockedUserIds, isBlockedBetween } from "../services/block.service.js";
import { getEntitlements } from "../services/entitlement.service.js";
import { announceMatch, ensureMatch } from "../services/match.service.js";
import { notify } from "../services/notification.service.js";
import { emitToUser } from "../socket/emit.js";
import { previewOf } from "./chat.controllers.js";
import { ageRangeToDob, dobForAge } from "../services/search.service.js";
import { escapeRegex } from "../utils/search.js";
import {
  ACCOUNT_STATUS,
  PROFILE_STATUS,
  VISIBILITY,
  MIN_AGE,
  MAX_AGE,
} from "../constants.js";

const parseCoords = (coords) => {
  if (!coords) return [null, null];
  if (Array.isArray(coords)) return [coords[1], coords[0]]; // [lat, lon]
  if (Array.isArray(coords.coordinates)) return [coords.coordinates[1], coords.coordinates[0]];
  const lat =
    coords.latitude ??
    coords.lati ??
    coords.lat ??
    coords.coordinates?.latitude ??
    coords.coordinates?.lat ??
    coords.coordinates?.[1];
  const lon =
    coords.longitude ??
    coords.longi ??
    coords.lng ??
    coords.coordinates?.longitude ??
    coords.coordinates?.lng ??
    coords.coordinates?.[0];
  return [Number(lat), Number(lon)];
};

/**
 * Calculates straight-line distance in kilometers between two geo coordinate sets
 * using the Haversine formula.
 */
const calculateDistanceKm = (coords1, coords2) => {
  if (!coords1 || !coords2) return null;

  const [lat1, lon1] = parseCoords(coords1);
  const [lat2, lon2] = parseCoords(coords2);

  if (
    !Number.isFinite(lat1) ||
    !Number.isFinite(lon1) ||
    !Number.isFinite(lat2) ||
    !Number.isFinite(lon2)
  ) {
    return null;
  }

  const R = 6371; // Earth radius in km
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
    Math.cos((lat2 * Math.PI) / 180) *
    Math.sin(dLon / 2) *
    Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 10) / 10;
};

/**
 * Calculates whole years age from Date of Birth.
 */
const calculateAge = (dateOfBirth) => {
  if (!dateOfBirth) return null;
  const dob = new Date(dateOfBirth);
  if (isNaN(dob.getTime())) return null;
  const now = new Date();
  let age = now.getFullYear() - dob.getFullYear();
  const m = now.getMonth() - dob.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < dob.getDate())) {
    age--;
  }
  return age;
};

/**
 * Flattens all 5 categories of interests into a single clean array of strings.
 */
const flattenInterests = (interestsObj) => {
  if (!interestsObj || typeof interestsObj !== "object") return [];
  const cultural = Array.isArray(interestsObj.cultural)
    ? interestsObj.cultural
    : [];
  const foodDrinks = Array.isArray(interestsObj.foodDrinks)
    ? interestsObj.foodDrinks
    : [];
  const sports = Array.isArray(interestsObj.sports) ? interestsObj.sports : [];
  const fashion = Array.isArray(interestsObj.fashion)
    ? interestsObj.fashion
    : [];
  const activities = Array.isArray(interestsObj.activities)
    ? interestsObj.activities
    : [];

  return [...cultural, ...foodDrinks, ...sports, ...fashion, ...activities]
    .filter(Boolean)
    .map((item) => String(item).trim());
};

/**
 * Collects all user IDs that should NOT be shown in the card deck:
 * - The viewer themselves
 * - Blocked or blocker accounts
 * - Already liked
 * - Already passed (unless rewound)
 * - Already matched
 * - Any IDs currently held in the client's local memory buffer (passed via `excludeIds`)
 */
const getExcludedUserIds = async (viewerId, clientExcludeIds = []) => {
  const [blocked, liked, passed, matches] = await Promise.all([
    getBlockedUserIds(viewerId),
    Like.find({ fromUserId: viewerId }).distinct("toUserId"),
    Pass.find({ passerId: viewerId }).distinct("passedUserId"),
    Match.find({ users: viewerId, status: "active" }).select("users").lean(),
  ]);

  const matchedUserIds = matches.flatMap((m) =>
    (m.users || []).map(String).filter((id) => id !== String(viewerId))
  );

  const excludeSet = new Set([
    String(viewerId),
    ...blocked.map(String),
    ...liked.map(String),
    ...passed.map(String),
    ...matchedUserIds,
    ...clientExcludeIds.map(String),
  ]);

  return Array.from(excludeSet);
};

/**
 * Formats a profile and its associated user into a high-performance,
 * zero-render-lag card object ready for client-side Tinder swipe UI.
 */
const buildSwipeCard = ({
  profile,
  user,
  photos = [],
  viewerInterests = [],
  viewerCoords = null,
  complement = false,
  complementText = null,
  like = false,
  passed = false,
  isPremium = null,
  isAgeVerified = false,
  isIdVerified = false,
}) => {
  // Combine profile.images and approved public ProfilePhotos without duplicates
  const rawImages = [
    ...(Array.isArray(profile.images) ? profile.images : []),
    ...photos.map((p) => p.url),
  ]
    .filter(Boolean)
    .map((url) => String(url).trim());

  const uniqueImages = [...new Set(rawImages)];

  // Flatten candidate interests and calculate shared overlap with viewer
  const candidateInterests = flattenInterests(profile.interests);
  const viewerSet = new Set(viewerInterests.map((t) => t.toLowerCase()));
  const sharedInterests = candidateInterests.filter((tag) =>
    viewerSet.has(tag.toLowerCase())
  );

  // Compute distance if coordinates available
  const candidateCoords = profile.location?.coordinates || null;
  const distanceKm = calculateDistanceKm(viewerCoords, candidateCoords);

  // Compute match score: base 60 + 10 per shared interest + 5 verified + 5 with photos
  let matchScore = 60;
  matchScore += Math.min(25, sharedInterests.length * 8);
  if (user?.isVerified) matchScore += 5;
  if (uniqueImages.length >= 2) matchScore += 5;
  if (matchScore > 98) matchScore = 98;

  const age = calculateAge(profile.dateOfBirth);

  return {
    userId: profile.userId,
    profileId: profile._id,
    fullName: user?.fullName || "Member",
    isVerified: Boolean(user?.isVerified),
    lastActiveAt: user?.lastActiveAt || null,
    age,
    dateOfBirth: profile.dateOfBirth,
    gender: profile.gender,
    religion: profile.religion,
    faith: profile.faith || [],
    ethnicity: profile.ethnicity || [],
    country: profile.country || "Bangladesh",
    city: profile.city || null,
    // No exact coordinates for other members; distanceKm says how far
    distanceKm,
    aboutMe: profile.aboutMe || "",
    educationLevel: profile.educationLevel || "",
    professionTitle: profile.professionTitle || "",
    maritalStatus: profile.maritalStatus || "never_married",
    heightCm: profile.heightCm || null,
    marriageIntentions: profile.marriageIntentions || {},
    aboutYou: profile.aboutYou || {},
    religiousPractices: profile.religiousPractices || [],
    languages: profile.languages || [],
    motherTongue: profile.motherTongue || [],
    personalityTraits: profile.personalityTraits || [],
    grewUpIn: profile.grewUpIn || [],
    nationality: profile.nationality || [],
    lifestyle: profile.lifestyle || {},
    faceVerification: profile.faceVerification || { isFaceVerified: false },
    isFaceVerified: Boolean(profile.faceVerification?.isFaceVerified),
    isAgeVerified: Boolean(isAgeVerified),
    isIdVerified: Boolean(isIdVerified),
    isPremium: Boolean(isPremium !== null ? isPremium : (user?.isPremium || false)),
    images: uniqueImages,
    primaryPhoto: uniqueImages[0] || null,
    interests: profile.interests || {},
    allInterests: candidateInterests,
    sharedInterests,
    sharedCount: sharedInterests.length,
    matchScore,
    completeness: profile.completeness || 0,
    complement: Boolean(complement),
    isComplement: Boolean(complement),
    complemented: Boolean(complement),
    complementText: complementText || null,
    action: {
      complement: Boolean(complement),
      isComplement: Boolean(complement),
      complemented: Boolean(complement),
      complementText: complementText || null,
      like: Boolean(like),
      passed: Boolean(passed),
    },
  };
};

export const getSwipeCards = asyncHandler(async (req, res) => {
  const viewerId = req.user._id;

  // 1. Fetch viewer user, profile, and partner preferences
  const [viewerUser, viewerProfile, viewerPref] = await Promise.all([
    User.findById(viewerId).select("gender fullName email isVerified").lean(),
    Profile.findOne({ userId: viewerId }).lean(),
    PartnerPreference.findOne({ userId: viewerId }).lean(),
  ]);

  // 2. Gender: Automatic opposite (male -> female, female -> male)
  const viewerGender =
    req.user.gender || viewerUser?.gender || viewerProfile?.gender || "male";
  const targetGender =
    req.query.gender || (viewerGender === "male" ? "female" : "male");

  // 3. Religion: Automatic same religion (or query override)
  const viewerReligion = viewerProfile?.religion || "islam";
  const targetReligion = req.query.religion || viewerReligion;

  // Check if a specific profileId or userId was requested in query
  const specificProfileId = req.query.profileId || req.query.profile_id;
  const specificUserId = req.query.userId || req.query.user_id;
  const hasSpecificTarget = Boolean(specificProfileId || specificUserId);

  // 4. Batch Limit: 1 if specific profileId/userId requested, otherwise default 3 cards (up to 20)
  const limit = hasSpecificTarget
    ? 1
    : Math.min(20, Math.max(1, Number(req.query.limit) || 3));

  // 5. Exclusions & Cursor Pagination:
  // Parse client-supplied excludeIds (profiles already cached in client store)
  const clientExcludeIds = (req.query.excludeIds || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  if (req.query.cursor) {
    try {
      const decoded = JSON.parse(
        Buffer.from(req.query.cursor, "base64").toString("utf8")
      );
      if (Array.isArray(decoded.exclude)) {
        clientExcludeIds.push(...decoded.exclude);
      } else if (decoded.lastId) {
        clientExcludeIds.push(String(decoded.lastId));
      }
    } catch (_) {
      clientExcludeIds.push(String(req.query.cursor).trim());
    }
  }

  const excludedUserIds = await getExcludedUserIds(viewerId, clientExcludeIds);

  // 6. Build Demographic Filter
  const statusQuery = req.query.status || req.query.profileStatus;
  const statusFilter = statusQuery
    ? statusQuery
    : { $in: [PROFILE_STATUS.PUBLISHED, PROFILE_STATUS.PENDING] };

  const filter = {
    profileStatus: statusFilter,
    isDiscoverable: true,
    addedByAdmin: { $ne: true }, // nobody answers swipes on staff-made profiles
    gender: targetGender,
    userId: { $nin: excludedUserIds },
  };

  // If a specific profileId or userId is requested, target only that profile
  if (specificProfileId) {
    filter._id = specificProfileId;
    delete filter.addedByAdmin;
    delete filter.userId;
    delete filter.gender;
  } else if (specificUserId) {
    filter.userId = specificUserId;
    delete filter.gender;
  }

  if (targetReligion) {
    filter.religion = targetReligion;
  }

  // Age range to Date of Birth
  const minAge =
    Number(req.query.minAge) || viewerPref?.ageRange?.min || MIN_AGE;
  const maxAge =
    Number(req.query.maxAge) || viewerPref?.ageRange?.max || MAX_AGE;
  const dobRange = ageRangeToDob(minAge, maxAge);
  if (dobRange) {
    filter.dateOfBirth = dobRange;
  }

  // Ethnicity filter (supports country names, demonyms, or codes with case-insensitive matching)
  const ethnicityQuery = req.query.ethnicity;
  if (ethnicityQuery) {
    const list = String(ethnicityQuery)
      .split(",")
      .map((e) => e.trim())
      .filter(Boolean);
    if (list.length) {
      const patterns = list.map((item) => {
        const escaped = escapeRegex(item);
        if (/bangladesh|bengali|bd/i.test(item)) return "bangladesh|bengali|bd";
        if (/pakistan|pakistani|pk/i.test(item)) return "pakistan|pakistani|pk";
        if (/india|indian|in/i.test(item)) return "india|indian|in";
        if (/egypt|egyptian|eg/i.test(item)) return "egypt|egyptian|eg";
        if (/turkey|turkish|tr/i.test(item)) return "turkey|turkish|tr";
        return escaped;
      });
      filter.ethnicity = { $in: patterns.map((p) => new RegExp(p, "i")) };
    }
  }

  // Faith filter
  const faithQuery = req.query.faith || req.query.sect;
  if (faithQuery) {
    const list = String(faithQuery)
      .split(",")
      .map((f) => f.trim())
      .filter(Boolean);
    if (list.length) {
      filter.faith = { $in: list };
    }
  }

  // Country filter
  if (req.query.country) {
    filter.country = new RegExp(escapeRegex(req.query.country.trim()), "i");
  }

  // City filter
  if (req.query.city) {
    filter.city = new RegExp(escapeRegex(req.query.city.trim()), "i");
  }

  // 7. Viewer interests and coordinates for distance and scoring
  const viewerInterests = flattenInterests(viewerProfile?.interests);
  const viewerCoords =
    (req.query.latitude && req.query.longitude
      ? {
        latitude: Number(req.query.latitude),
        longitude: Number(req.query.longitude),
      }
      : viewerProfile?.location?.coordinates) || null;

  // 8. Fetch candidate profiles (up to 40 candidates, or 1 if specific target)
  const candidateProfiles = await Profile.find(filter)
    .sort({ completeness: -1, publishedAt: -1, createdAt: -1 })
    .limit(hasSpecificTarget ? 1 : 40)
    .lean();

  if (!candidateProfiles.length) {
    return res.status(200).json(
      new ApiResponse(
        200,
        {
          cards: [],
          totalReturned: 0,
          limit,
          hasMore: false,
          nextCursor: null,
          viewerGender,
          targetGender,
          targetReligion,
        },
        "No matching profiles found"
      )
    );
  }

  const candidateUserIds = candidateProfiles.map((p) => p.userId);

  // 9. Batch fetch Users, ProfilePhotos, Likes, Passes, Subscriptions, and ID Verifications in parallel
  const [users, photos, incomingLikes, outgoingLikes, passes, activeSubs, approvedVerifications] = await Promise.all([
    User.find({
      _id: { $in: candidateUserIds },
      accountStatus: ACCOUNT_STATUS.ACTIVE,
    })
      .select("fullName isVerified isPremium lastActiveAt isAgeVerified isIdVerified")
      .lean(),
    ProfilePhoto.find({
      userId: { $in: candidateUserIds },
      isApproved: true,
      visibility: VISIBILITY.PUBLIC,
    })
      .select("userId url isPrimary")
      .lean(),
    Like.find({
      fromUserId: { $in: candidateUserIds },
      toUserId: viewerId,
      status: { $ne: "withdrawn" },
    }).lean(),
    Like.find({
      fromUserId: viewerId,
      toUserId: { $in: candidateUserIds },
      status: { $ne: "withdrawn" },
    }).lean(),
    Pass.find({
      passerId: viewerId,
      passedUserId: { $in: candidateUserIds },
    }).lean(),
    Subscription.find({
      userId: { $in: candidateUserIds },
      status: "active",
      endsAt: { $gt: new Date() },
    }).select("userId").lean(),
    ProfileVerification.find({
      userId: { $in: candidateUserIds },
      status: "approved",
    }).distinct("userId"),
  ]);

  const approvedIdSet = new Set(approvedVerifications.map(String));
  const userMap = new Map(users.map((u) => [String(u._id), u]));
  const photoMap = new Map();
  for (const photo of photos) {
    const uid = String(photo.userId);
    if (!photoMap.has(uid)) photoMap.set(uid, []);
    photoMap.get(uid).push(photo);
  }
  const incomingLikeMap = new Map(incomingLikes.map((l) => [String(l.fromUserId), l]));
  const outgoingLikeMap = new Map(outgoingLikes.map((l) => [String(l.toUserId), l]));
  const passedUserSet = new Set(passes.map((p) => String(p.passedUserId)));
  const premiumUserSet = new Set([
    ...activeSubs.map((s) => String(s.userId)),
    ...users.filter((u) => u.isPremium).map((u) => String(u._id)),
  ]);

  // 10. Format and score candidates
  let formattedCards = candidateProfiles
    .map((profile) => {
      const uid = String(profile.userId);
      const user = userMap.get(uid);
      if (!user) return null; // Inactive or deleted user

      const userPhotos = photoMap.get(uid) || [];
      const incLike = incomingLikeMap.get(uid);
      const outLike = outgoingLikeMap.get(uid);
      const compLike =
        (incLike?.isComplement && incLike) ||
        (outLike?.isComplement && outLike) ||
        null;
      const isComplement = Boolean(compLike?.isComplement);
      const complementText = compLike?.complementText || null;
      const isLiked = Boolean(outLike || incLike);
      const isPassed = passedUserSet.has(uid);
      const isIdVerified = approvedIdSet.has(uid) || Boolean(user?.isIdVerified);
      const isAgeVerified = approvedIdSet.has(uid) || Boolean(user?.isAgeVerified);

      return buildSwipeCard({
        profile,
        user,
        photos: userPhotos,
        viewerInterests,
        viewerCoords,
        complement: isComplement,
        complementText,
        like: isLiked,
        passed: isPassed,
        isPremium: premiumUserSet.has(uid),
        isAgeVerified,
        isIdVerified,
      });
    })
    .filter(Boolean);

  // 11. Distance Filter (accepts maxDistanceKm, distanceKm, distance, or maxDistanceMiles)
  let maxDistanceKm = Number(
    req.query.maxDistanceKm ?? req.query.distanceKm ?? req.query.distance
  );
  if (!Number.isFinite(maxDistanceKm) && req.query.maxDistanceMiles) {
    maxDistanceKm = Number(req.query.maxDistanceMiles) * 1.60934;
  }

  let viewerHasNoLocation = false;
  if (Number.isFinite(maxDistanceKm) && maxDistanceKm > 0) {
    if (!viewerCoords) {
      viewerHasNoLocation = true;
      formattedCards = [];
    } else {
      formattedCards = formattedCards.filter(
        (c) => c.distanceKm !== null && c.distanceKm <= maxDistanceKm
      );
    }
  }

  // 12. Rank candidates:
  // Most shared interests first -> highest match score -> highest completeness
  formattedCards.sort((a, b) => {
    if (b.sharedCount !== a.sharedCount) {
      return b.sharedCount - a.sharedCount;
    }
    if (b.matchScore !== a.matchScore) {
      return b.matchScore - a.matchScore;
    }
    return b.completeness - a.completeness;
  });

  // 13. Slice to desired limit (1 if specific profileId/userId requested, otherwise limit)
  const finalCards = formattedCards.slice(0, limit);
  const hasMore = formattedCards.length > finalCards.length;

  const nextCursor =
    hasMore && finalCards.length > 0
      ? Buffer.from(
          JSON.stringify({
            lastId: String(finalCards[finalCards.length - 1].userId),
            exclude: [
              ...clientExcludeIds,
              ...finalCards.map((c) => String(c.userId)),
            ],
          })
        ).toString("base64")
      : null;

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        cards: finalCards,
        totalReturned: finalCards.length,
        limit,
        hasMore,
        nextCursor,
        viewerGender,
        targetGender,
        targetReligion,
        ...(viewerHasNoLocation ? { viewerHasNoLocation: true } : {}),
      },
      viewerHasNoLocation
        ? "Add your location to filter by distance"
        : "Swipe cards retrieved successfully"
    )
  );
});




export const handleSwipeAction = asyncHandler(async (req, res) => {
  const viewerId = req.user._id;
  const { action, targetUserId } = req.body;

  if (!action) {
    throw new ApiError(400, "Action is required ('pass', 'like', 'complement', 'undo')");
  }

  const normAction = String(action || "").trim().toLowerCase();
  const isPass = normAction === "pass";
  const isLike = normAction === "like";
  const isComplement = normAction === "complement" || normAction === "compliment";
  const isUndo = normAction === "undo";

  // Validate target availability for swiping actions (pass, like, complement)
  if (!isUndo) {
    if (!targetUserId) {
      throw new ApiError(400, "targetUserId is required");
    }

    if (String(targetUserId) === String(viewerId)) {
      throw new ApiError(400, "Cannot swipe on yourself", [], "SELF_ACTION");
    }

    const targetUserDoc = await User.findById(targetUserId).select("accountStatus gender").lean();
    if (!targetUserDoc || targetUserDoc.accountStatus !== ACCOUNT_STATUS.ACTIVE) {
      throw new ApiError(404, "Target user unavailable", [], "TARGET_UNAVAILABLE");
    }

    const blocked = await isBlockedBetween(viewerId, targetUserId);
    if (blocked) {
      throw new ApiError(403, "Cannot interact with a blocked member", [], "BLOCKED");
    }

    if (isLike || isComplement) {
      const targetProfile = await Profile.findOne({ userId: targetUserId })
        .select("gender profileStatus isDiscoverable")
        .lean();
      if (!targetProfile || targetProfile.profileStatus !== PROFILE_STATUS.PUBLISHED || !targetProfile.isDiscoverable) {
        throw new ApiError(404, "Target profile unavailable", [], "TARGET_UNAVAILABLE");
      }

      const viewerGender = req.user.gender || (await Profile.findOne({ userId: viewerId }).select("gender"))?.gender;
      const targetGender = targetUserDoc.gender || targetProfile.gender;
      if (viewerGender && targetGender && viewerGender.toLowerCase() === targetGender.toLowerCase()) {
        throw new ApiError(400, "Cannot like or compliment a member of the same gender", [], "NOT_ELIGIBLE");
      }

      const alreadyLiked = Boolean(
        await Like.exists({ fromUserId: viewerId, toUserId: targetUserId })
      );
      if (alreadyLiked) {
        throw new ApiError(409, "You have already liked or sent a compliment to this profile", [], "ALREADY_LIKED");
      }
    }
  }

  // Helper to fetch enriched matchedUser details
  const getMatchedUserDetails = async (targetId) => {
    const [targetUser, targetProfile, targetPhoto] = await Promise.all([
      User.findById(targetId).select("fullName isVerified gender").lean(),
      Profile.findOne({ userId: targetId }).select("dateOfBirth images gender").lean(),
      ProfilePhoto.findOne({ userId: targetId, isApproved: true, isPrimary: true }).select("url").lean(),
    ]);
    return {
      _id: targetId,
      userId: targetId,
      fullName: targetUser?.fullName || "Member",
      photoUrl: targetPhoto?.url || targetProfile?.images?.[0] || null,
      age: calculateAge(targetProfile?.dateOfBirth),
      gender: targetUser?.gender || targetProfile?.gender,
    };
  };

  // ===================== ACTION: PASS (Cross icon) =====================
  if (isPass) {
    if (!targetUserId) throw new ApiError(400, "targetUserId is required");

    await Pass.updateOne(
      { passerId: viewerId, passedUserId: targetUserId },
      { $set: { passerId: viewerId, passedUserId: targetUserId } },
      { upsert: true }
    );

    return res.status(200).json(
      new ApiResponse(
        200,
        {
          action: "pass",
          targetUserId,
        },
        "Profile passed successfully"
      )
    );
  }

  // ========== ACTION: LIKE (Make Friend / Heart) =========
  if (isLike) {
    if (!targetUserId) throw new ApiError(400, "targetUserId is required");
    if (String(targetUserId) === String(viewerId)) {
      throw new ApiError(400, "Cannot like yourself");
    }

    // If user previously passed on this candidate, remove the pass
    await Pass.deleteOne({ passerId: viewerId, passedUserId: targetUserId });

    const entitlements = await getEntitlements(viewerId);

    // Check daily like counter
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const alreadyLiked = Boolean(
      await Like.exists({ fromUserId: viewerId, toUserId: targetUserId })
    );

    const usedToday = await Like.countDocuments({
      fromUserId: viewerId,
      createdAt: { $gte: today },
    });

    if (!alreadyLiked && usedToday >= entitlements.maxLikesPerDay) {
      throw new ApiError(
        429,
        `Daily like limit reached (${entitlements.maxLikesPerDay}). Upgrade plan for unlimited likes.`
      );
    }

    // Save Like
    await Like.findOneAndUpdate(
      { fromUserId: viewerId, toUserId: targetUserId },
      { $setOnInsert: { fromUserId: viewerId, toUserId: targetUserId, status: "pending" } },
      { upsert: true }
    );

    // Check mutual like -> automatic match
    const mutual = await Like.findOne({
      fromUserId: targetUserId,
      toUserId: viewerId,
    });

    let match = null;
    let conversation = null;
    let isMatch = false;
    let matchedUser = null;

    if (mutual) {
      const matchRes = await ensureMatch(viewerId, targetUserId);
      match = matchRes.match;
      conversation = matchRes.conversation;
      isMatch = true;

      matchedUser = await getMatchedUserDetails(targetUserId);

      await announceMatch({
        match,
        conversation,
        names: {
          [String(viewerId)]: req.user?.fullName,
        },
      });
    }

    return res.status(200).json(
      new ApiResponse(
        200,
        {
          action: "like",
          targetUserId,
          isMatch,
          matchId: match?._id || null,
          conversationId: conversation?._id || match?.conversationId || null,
          ...(matchedUser ? { matchedUser } : {}),
        },
        isMatch ? "🎉 It's a Match!" : "Like sent successfully"
      )
    );
  }

  // ===================== ACTION: COMPLEMENT / COMPLIMENT =====================
  if (isComplement) {
    if (!targetUserId) throw new ApiError(400, "targetUserId is required");
    if (String(targetUserId) === String(viewerId)) {
      throw new ApiError(400, "Cannot send a complement to yourself");
    }

    const complementText = typeof req.body?.text === "string" ? req.body.text.trim() : "";
    if (!complementText) {
      throw new ApiError(400, "Compliment text is required");
    }
    if (complementText.length > 500) {
      throw new ApiError(400, "Compliment text cannot exceed 500 characters", [], "INVALID_TEXT_LENGTH");
    }

    // If user previously passed on this candidate, remove the pass
    await Pass.deleteOne({ passerId: viewerId, passedUserId: targetUserId });

    const entitlements = await getEntitlements(viewerId);

    // Check daily like counter
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const alreadyLiked = Boolean(
      await Like.exists({ fromUserId: viewerId, toUserId: targetUserId })
    );

    const usedToday = await Like.countDocuments({
      fromUserId: viewerId,
      createdAt: { $gte: today },
    });

    if (!alreadyLiked && usedToday >= entitlements.maxLikesPerDay) {
      throw new ApiError(
        429,
        `Daily like limit reached (${entitlements.maxLikesPerDay}). Upgrade plan for unlimited likes.`
      );
    }

    // 1. Save Like with complement flag and text
    await Like.findOneAndUpdate(
      { fromUserId: viewerId, toUserId: targetUserId },
      {
        $set: {
          isComplement: true,
          complementText,
        },
        $setOnInsert: { fromUserId: viewerId, toUserId: targetUserId, status: "pending" },
      },
      { upsert: true }
    );

    // 2. Check mutual like -> automatic match
    const mutual = await Like.findOne({
      fromUserId: targetUserId,
      toUserId: viewerId,
    });

    let match = null;
    let conversation = null;
    let isMatch = false;
    let matchedUser = null;

    if (mutual) {
      const matchRes = await ensureMatch(viewerId, targetUserId);
      match = matchRes.match;
      conversation = matchRes.conversation;
      isMatch = true;

      matchedUser = await getMatchedUserDetails(targetUserId);

      await announceMatch({
        match,
        conversation,
        names: {
          [String(viewerId)]: req.user?.fullName,
        },
      });
    }

    // 3. Find or open conversation
    if (!conversation) {
      conversation = await Conversation.findOne({
        participants: { $all: [viewerId, targetUserId], $size: 2 },
      });
    }

    if (!conversation) {
      conversation = await Conversation.create({
        participants: [viewerId, targetUserId],
        matchId: match?._id,
      });
    } else if (match && !conversation.matchId) {
      conversation.matchId = match._id;
      await conversation.save();
    }

    // 4. Create compliment message
    const message = await Message.create({
      conversationId: conversation._id,
      senderId: viewerId,
      receiverId: targetUserId,
      messageType: "text",
      text: complementText,
    });

    // 5. Update Conversation preview and unread count
    await Conversation.updateOne(
      { _id: conversation._id },
      {
        $set: {
          lastMessageAt: message.createdAt,
          lastMessagePreview: previewOf(message),
          lastMessageSender: viewerId,
        },
        $inc: { [`unread.${targetUserId}`]: 1 },
        $pull: { archivedBy: targetUserId },
      }
    );

    // 6. Realtime socket event & notification
    emitToUser(targetUserId, "message:new", message);

    await notify({
      userId: targetUserId,
      type: "complement_received",
      title: `${req.user.fullName || "Someone"} sent you a compliment!`,
      body: complementText,
      data: {
        conversationId: conversation._id,
        messageId: message._id,
        senderId: viewerId,
      },
    });

    return res.status(200).json(
      new ApiResponse(
        200,
        {
          action: "complement",
          targetUserId,
          text: complementText,
          messageId: message._id,
          conversationId: conversation._id,
          isMatch,
          matchId: match?._id || null,
          ...(matchedUser ? { matchedUser } : {}),
        },
        isMatch ? "🎉 It's a Match! Compliment sent." : "Compliment sent successfully"
      )
    );
  }

  // ===================== ACTION: UNDO / PREVIOUS (Rewind icon) =====================
  if (isUndo) {
    // Find the most recently passed profile
    const lastPass = await Pass.findOne({ passerId: viewerId }).sort({
      createdAt: -1,
    });

    if (!lastPass) {
      throw new ApiError(400, "No previous passed profile to rewind", [], "NO_PREVIOUS_PASS");
    }

    const rewoundUserId = lastPass.passedUserId;

    // Remove the pass so the user is un-passed
    await Pass.deleteOne({ _id: lastPass._id });

    // Check if rewound candidate is active and not blocked
    const targetUserDoc = await User.findById(rewoundUserId).select("accountStatus").lean();
    const blocked = await isBlockedBetween(viewerId, rewoundUserId);
    if (!targetUserDoc || targetUserDoc.accountStatus !== ACCOUNT_STATUS.ACTIVE || blocked) {
      throw new ApiError(404, "Passed profile is no longer available", [], "TARGET_UNAVAILABLE");
    }

    // Fetch the rewound profile to return its full card for immediate render
    const [rewoundUser, rewoundProfile, photos, incLike, outLike, activeSub] = await Promise.all([
      User.findById(rewoundUserId).select("fullName isVerified isPremium lastActiveAt").lean(),
      Profile.findOne({ userId: rewoundUserId }).lean(),
      ProfilePhoto.find({
        userId: rewoundUserId,
        isApproved: true,
        visibility: VISIBILITY.PUBLIC,
      }).select("url isPrimary").lean(),
      Like.findOne({
        fromUserId: rewoundUserId,
        toUserId: viewerId,
        status: { $ne: "withdrawn" },
      }).lean(),
      Like.findOne({
        fromUserId: viewerId,
        toUserId: rewoundUserId,
        status: { $ne: "withdrawn" },
      }).lean(),
      Subscription.findOne({
        userId: rewoundUserId,
        status: "active",
        endsAt: { $gt: new Date() },
      }).select("_id").lean(),
    ]);

    if (!rewoundProfile) {
      return res.status(200).json(
        new ApiResponse(
          200,
          { action: "undo", rewoundUserId, userId: rewoundUserId, targetUserId: rewoundUserId },
          "Previous profile un-passed"
        )
      );
    }

    const viewerProfile = await Profile.findOne({ userId: viewerId }).lean();
    const viewerInterests = flattenInterests(viewerProfile?.interests);

    const compLike =
      (incLike?.isComplement && incLike) ||
      (outLike?.isComplement && outLike) ||
      null;
    const isComplement = Boolean(compLike?.isComplement);
    const complementText = compLike?.complementText || null;
    const isLiked = Boolean(outLike || incLike);

    const isApprovedId = Boolean(
      await ProfileVerification.exists({
        userId: rewoundUserId,
        status: "approved",
      })
    );

    const rewoundCard = buildSwipeCard({
      profile: rewoundProfile,
      user: rewoundUser,
      photos,
      viewerInterests,
      viewerCoords: viewerProfile?.location?.coordinates || null,
      complement: isComplement,
      complementText,
      like: isLiked,
      passed: false,
      isPremium: Boolean(activeSub || rewoundUser?.isPremium),
      isAgeVerified: isApprovedId || Boolean(rewoundUser?.isAgeVerified),
      isIdVerified: isApprovedId || Boolean(rewoundUser?.isIdVerified),
    });

    return res.status(200).json(
      new ApiResponse(
        200,
        {
          action: "undo",
          rewoundUserId,
          userId: rewoundUserId,
          targetUserId: rewoundUserId,
          card: rewoundCard,
        },
        "Previous profile restored to card deck"
      )
    );
  }

  throw new ApiError(400, `Unknown swipe action '${action}'`);
});
