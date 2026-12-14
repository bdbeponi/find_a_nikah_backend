import fs from "fs/promises";
import path from "path";
import { asyncHandler } from "../utils/asyncHandler.js";
import { ApiError } from "../utils/apiError.js";
import { ApiResponse } from "../utils/apiResponse.js";
import { requireString } from "../utils/requireString.js";
import { User } from "../models/user.model.js";
import { Profile } from "../models/profile.model.js";
import { PartnerPreference } from "../models/partnerPreference.model.js";
import { ProfilePhoto } from "../models/profilePhoto.model.js";
import { ProfileVerification } from "../models/profileVerification.model.js";
import { cookieOptions, issueTokens } from "../services/auth.service.js";
import { deliverOtp, issueOtp, verifyOtp } from "../services/otp.service.js";
import { generateAiBioForUser } from "../services/ai.service.js";
import {
  ACCOUNT_STATUS,
  ACCOUNT_TYPES,
  FAITH,
  GENDERS,
  HEIGHT_CM_MAX,
  HEIGHT_CM_MIN,
  KNOW_DURATIONS,
  MARRIAGE_TIMELINES,
  MAX_AGE,
  MIN_AGE,
  ONBOARDING_INTENTS,
  PROFILE_FOR,
  PROFILE_STATUS,
  REFERRAL_SOURCES,
  RELIGIONS,
  RELIGIOUS_PRACTICES,
  ROLES,
} from "../constants.js";
import { computeCompleteness } from "./profile.controllers.js";

/**
 * Sign-up email and phone codes. Off for now (the owner's call, 2026-12): sign-up
 * goes straight through without them. Set SIGNUP_OTP=on in .env to require them again.
 * The web sign-up reads `otpRequired` from these responses, so nothing else changes.
 */
const signupOtpOn = () => process.env.SIGNUP_OTP === "on";

const clientInfo = (req) => ({
  userAgent: req.headers["user-agent"]?.slice(0, 400),
  ip: req.ip,
});

const withTokens = (res, status, { accessToken, refreshToken }, data, message) =>
  res
    .status(status)
    .cookie("accessToken", accessToken, cookieOptions())
    .cookie("refreshToken", refreshToken, cookieOptions())
    .json(new ApiResponse(status, { ...data, accessToken, refreshToken }, message));

/**
 * Flexible Date parser.
 * Handles "YYYY-MM-DD", "DD-MM-YYYY", "03 Feb 1998", common typos ("fed" -> "feb"), etc.
 */
export const parseDateOfBirth = (val) => {
  if (!val) return null;
  if (val instanceof Date && !Number.isNaN(val.getTime())) return val;
  if (typeof val === "string") {
    let clean = val.trim();
    // Common typo correction: "fed" -> "feb"
    clean = clean.replace(/\bfed\b/i, "feb");

    // Direct JS Date parse
    let d = new Date(clean);
    if (!Number.isNaN(d.getTime())) return d;

    // DD-MM-YYYY or DD/MM/YYYY
    const m = clean.match(/^(\d{1,2})[-/.\s]+(\d{1,2})[-/.\s]+(\d{4})$/);
    if (m) {
      d = new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
      if (!Number.isNaN(d.getTime())) return d;
    }
  }
  return null;
};

/**
 * Flexible language parser.
 * Handles arrays, comma-separated strings, or single string.
 */
const parseLanguages = (val) => {
  if (Array.isArray(val)) return val.map(String).map((s) => s.trim()).filter(Boolean);
  if (typeof val === "string" && val.trim()) {
    return val.split(",").map((s) => s.trim()).filter(Boolean);
  }
  return ["English"];
};

/**
 * Flexible Height parser.
 * Handles pure numbers (145), cm strings ("145cm", "145cm  4'9\"", "124cm  4.1"),
 * and feet/inches strings ("5'9\"", "5.9").
 */
export const parseHeightCm = (val) => {
  if (val === undefined || val === null || val === "") return null;
  if (typeof val === "number" && Number.isFinite(val)) return Math.round(val);
  if (typeof val === "string") {
    const str = val.trim();
    // 1. If it contains "cm" (e.g. "145cm  4'9\"", "124cm  4.1", "150 cm")
    const cmMatch = str.match(/(\d{2,3})\s*cm/i);
    if (cmMatch) return parseInt(cmMatch[1], 10);

    // 2. Pure or leading cm number >= 100
    const leadingNumberMatch = str.match(/^(\d{2,3})/);
    if (leadingNumberMatch && parseInt(leadingNumberMatch[1], 10) >= 100) {
      return parseInt(leadingNumberMatch[1], 10);
    }

    // 3. Feet and inches (e.g. "5'9\"", "5'9", "5 ft 9 in")
    const ftInMatch = str.match(/^(\d)['`’ft.\s]+(\d{1,2})?["in\s]*$/i);
    if (ftInMatch) {
      const feet = parseInt(ftInMatch[1], 10);
      const inches = ftInMatch[2] ? parseInt(ftInMatch[2], 10) : 0;
      return Math.round((feet * 12 + inches) * 2.54);
    }

    const anyNum = parseInt(str, 10);
    if (Number.isFinite(anyNum)) return anyNum;
  }
  return null;
};

/**
 * STEP 1: POST /api/v1/onboarding/email/send-code
 * Send email verification OTP
 */
export const sendEmailOtp = asyncHandler(async (req, res) => {
  const { email } = req.body;
  const targetEmail = requireString(email, "Email").toLowerCase();

  const existing = await User.findOne({
    email: targetEmail,
    accountStatus: ACCOUNT_STATUS.ACTIVE,
    isOnboardingComplete: true,
  });

  if (existing) {
    throw new ApiError(409, "An account with this email already exists");
  }
  if (!signupOtpOn()) {
    return res.status(200).json(new ApiResponse(200, { otpRequired: false }, "Email accepted"));
  }

  const code = await issueOtp(targetEmail, "email_verification");
  const delivered = await deliverOtp(targetEmail, code, "email_verification");
  const devCode = process.env.NODE_ENV === "production" ? null : delivered;

  return res.status(200).json(
    new ApiResponse(200, { devCode, otpRequired: true }, "Verification code sent to your email")
  );
});

/**
 * STEP 2: POST /api/v1/onboarding/email/verify-code
 * Verify the OTP received via email
 */
export const verifyEmailOtp = asyncHandler(async (req, res) => {
  const { email, code } = req.body;
  const targetEmail = requireString(email, "Email").toLowerCase();
  const targetCode = requireString(code, "Verification code");

  await verifyOtp(targetEmail, "email_verification", targetCode);

  return res.status(200).json(
    new ApiResponse(200, { email: targetEmail, verified: true }, "Email verified successfully")
  );
});

/**
 * STEP 3: POST /api/v1/onboarding/account
 * Create account with email & password after verification
 */
export const registerAccount = asyncHandler(async (req, res) => {
  const { email, password, confirmPassword } = req.body;
  const targetEmail = requireString(email, "Email").toLowerCase();

  if (typeof password !== "string" || password.length < 6) {
    throw new ApiError(400, "Password must be at least 6 characters");
  }

  if (confirmPassword && password !== confirmPassword) {
    throw new ApiError(400, "Password and confirm password do not match");
  }

  let user = await User.findOne({ email: targetEmail });
  if (user && user.isOnboardingComplete) {
    throw new ApiError(409, "An account with this email already exists. Please log in.");
  }

  if (!user) {
    user = await User.create({
      fullName: targetEmail.split("@")[0] || "New Member",
      email: targetEmail,
      password,
      role: ROLES.MEMBER,
      isEmailVerified: true,
      onboardingStep: 4,
      accountStatus: ACCOUNT_STATUS.ACTIVE,
    });
  } else {
    user.password = password;
    user.isEmailVerified = true;
    user.onboardingStep = Math.max(user.onboardingStep || 1, 4);
    await user.save();
  }

  const tokens = await issueTokens(user, clientInfo(req));

  return withTokens(
    res,
    201,
    tokens,
    {
      user: {
        _id: user._id,
        email: user.email,
        fullName: user.fullName,
        onboardingStep: user.onboardingStep,
        isOnboardingComplete: user.isOnboardingComplete,
      },
    },
    "Account created. Proceed to profile details."
  );
});

/**
 * GET /api/v1/onboarding/status
 * Fetches current onboarding progress and existing answers
 */
export const getOnboardingStatus = asyncHandler(async (req, res) => {
  const userId = req.user._id;

  const [user, profile, preference, photos, verifications] = await Promise.all([
    User.findById(userId).select("fullName email phone gender onboardingStep isOnboardingComplete isPhoneVerified isEmailVerified"),
    Profile.findOne({ userId }).lean(),
    PartnerPreference.findOne({ userId }).lean(),
    ProfilePhoto.find({ userId }).select("url isPrimary isApproved visibility").lean(),
    ProfileVerification.find({ userId }).select("documentType status").lean(),
  ]);

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        user,
        profile,
        preference,
        photos,
        verifications,
        currentStep: user?.onboardingStep || profile?.onboardingStep || 4,
        isCompleted: Boolean(user?.isOnboardingComplete && profile?.isOnboardingCompleted),
      },
      "Onboarding status"
    )
  );
});


export const getAiGeneratedBio = asyncHandler(async (req, res) => {
  const userId = req.user._id;
  const tone = req.query.tone || req.body.tone || "balanced";
  const keywords = req.query.keywords || req.body.keywords || "";

  const result = await generateAiBioForUser(userId, { tone, keywords });

  return res.status(200).json(
    new ApiResponse(
      200,
      result,
      "AI bio generated successfully"
    )
  );
});


export const saveOnboardingStep = asyncHandler(async (req, res) => {
  const userId = req.user._id;

  // Accept data whether passed nested in req.body.data OR flat in req.body
  const payload =
    req.body?.data && typeof req.body.data === "object"
      ? { ...req.body, ...req.body.data }
      : req.body || {};

  const stepNumber = Number(payload.step);
  if (!Number.isInteger(stepNumber) || stepNumber < 4 || stepNumber > 27) {
    throw new ApiError(400, "Step must be an integer between 4 and 27");
  }

  const nextStep = Math.min(stepNumber + 1, 27);
  let user = await User.findById(userId);
  let profile = await Profile.findOne({ userId });

  // Handle skip action
  if (payload.isSkip) {
    if (user && (user.onboardingStep || 1) <= stepNumber) {
      user.onboardingStep = nextStep;
      await user.save({ validateBeforeSave: false });
    }
    if (profile && (profile.onboardingStep || 1) <= stepNumber) {
      profile.onboardingStep = nextStep;
      await profile.save({ validateBeforeSave: false });
    }
    return res.status(200).json(
      new ApiResponse(200, { step: nextStep, skipped: true }, `Step ${stepNumber} skipped`)
    );
  }

  // Common profile fields accumulator
  const profileUpdates = { onboardingStep: nextStep };
  let aiBioResult = null;


  // console.log("payload.profileFor", payload.profileFor)

  switch (stepNumber) {
    case 4: {
      // Step 4: Individual or family account & core demographics
      const accountType = payload.accountType;
      if (!ACCOUNT_TYPES.includes(accountType)) {
        throw new ApiError(400, `accountType must be one of: ${ACCOUNT_TYPES.join(", ")}`);
      }

      let profileFor = payload.profileFor;



      if (!profileFor) {
        profileFor = undefined;
      } else {
        if (!profileFor || !PROFILE_FOR.includes(profileFor)) {
          throw new ApiError(
            400,
            `profileFor is required for family accounts and must be one of: ${PROFILE_FOR.join(", ")}`
          );
        }
      }

      const gender = payload.gender;

      if (!gender || !GENDERS.includes(gender)) {
        throw new ApiError(400, `Gender must be one of: ${GENDERS.join(", ")}`);
      }

      const religion = payload.religion;
      if (!religion || !RELIGIONS.includes(religion)) {
        throw new ApiError(400, `Religion must be one of: ${RELIGIONS.join(", ")}`);
      }

      // If religion is Islam, validate faith if provided
      const faith = payload.faith;

      if (faith) {
        if (!Array.isArray(faith)) {
          throw new ApiError(400, "Faith must be an array.");
        }

        const isValid = faith.every((item) => FAITH.includes(item));

        if (!isValid) {
          throw new ApiError(400, `Faith items must be chosen from: ${FAITH.join(", ")}`);
        }
      }


      const fullName = requireString(payload.fullName, "Full name");

      // Date of birth parsing & validation
      const rawDob = payload.dateOfBirth;
      const dobDate = parseDateOfBirth(rawDob);
      if (!dobDate) {
        throw new ApiError(
          400,
          "Date of birth is not a valid date. Example: 1998-05-15 or 15 Feb 1998"
        );
      }

      // Age calculation
      const now = new Date();
      let age = now.getFullYear() - dobDate.getFullYear();
      const monthDiff = now.getMonth() - dobDate.getMonth();
      if (monthDiff < 0 || (monthDiff === 0 && now.getDate() < dobDate.getDate())) age--;

      if (age < MIN_AGE) {
        throw new ApiError(
          400,
          `You must be at least ${MIN_AGE} years old to register. (Year ${dobDate.getFullYear()} is under ${MIN_AGE})`
        );
      }
      if (age > MAX_AGE) {
        throw new ApiError(400, `Age must be under ${MAX_AGE} years old`);
      }

      const languages = parseLanguages(payload.languages);

      const ensureArray = (value) => {
        if (!value) return [];
        if (Array.isArray(value)) return value.flat();
        return [value];
      };

      // intent
      const intent = payload.intent;
      if (!intent || !ONBOARDING_INTENTS.includes(intent)) {
        throw new ApiError(400, `Intent must be one of: ${ONBOARDING_INTENTS.join(", ")}`);
      }

      // referralSource
      const referralSource = payload.referralSource;
      if (!referralSource || !REFERRAL_SOURCES.includes(referralSource)) {
        throw new ApiError(400, `Referral source must be one of: ${REFERRAL_SOURCES.join(", ")}`);
      }

      const nationality = ensureArray(payload.nationality);
      const grewUpIn = ensureArray(payload.grewUpIn);
      const ethnicity = ensureArray(payload.ethnicity);

      // heightCm
      const h = parseHeightCm(payload.heightCm);
      if (h === null) {
        throw new ApiError(400, "Height is required (e.g. 145cm or 160)");
      }
      if (h < HEIGHT_CM_MIN || h > HEIGHT_CM_MAX) {
        throw new ApiError(
          400,
          `Height must be between ${HEIGHT_CM_MIN} cm and ${HEIGHT_CM_MAX} cm (received ${h} cm)`
        );
      }

      // Save to User
      user.fullName = fullName;
      user.gender = gender;
      user.onboardingStep = Math.max(user.onboardingStep || 1, nextStep);
      await user.save({ validateBeforeSave: false });

      // Build Profile update
      const updateSet = {
        accountType,
        profileFor,
        gender,
        dateOfBirth: dobDate,
        religion,
        languages,
        motherTongue: languages[0],
        onboardingStep: Math.max(profile?.onboardingStep || 1, nextStep),
        intent,
        referralSource,
        nationality,
        grewUpIn,
        ethnicity,
        heightCm: h,
      };
      if (faith) {
        updateSet.faith = faith;
      }

      // Save to Profile
      profile = await Profile.findOneAndUpdate(
        { userId },
        {
          $set: updateSet,
          ...(religion !== "islam" ? { $unset: { faith: "" } } : {}),
        },
        { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true }
      );

      profileUpdates.intent = intent;
      profileUpdates.referralSource = referralSource;
      profileUpdates.nationality = nationality;
      profileUpdates.grewUpIn = grewUpIn;
      profileUpdates.ethnicity = ethnicity;
      profileUpdates.heightCm = h;

      break;
    }




    case 5:

      // educationLevel
      if (payload.educationLevel) profileUpdates.educationLevel = payload.educationLevel;

      // professionTitle
      if (payload.professionTitle) profileUpdates.professionTitle = payload.professionTitle;

      // maritalStatus
      if (payload.maritalStatus) profileUpdates.maritalStatus = payload.maritalStatus;


      // getTOknowDuration
      const getToknowDuration = payload.getToknowDuration;
      const marriageTimeline = payload.marriageTimeline;
      if (getToknowDuration && !KNOW_DURATIONS.includes(getToknowDuration)) {
        throw new ApiError(400, `Get to know duration must be one of: ${KNOW_DURATIONS.join(", ")}`);
      }
      if (marriageTimeline && !MARRIAGE_TIMELINES.includes(marriageTimeline)) {
        throw new ApiError(400, `Marriage timeline must be one of: ${MARRIAGE_TIMELINES.join(", ")}`);
      }

      if (payload.getToknowDuration) {
        profileUpdates["marriageIntentions.getToknowDuration"] = payload.getToknowDuration;
      }
      if (payload.marriageTimeline) {
        profileUpdates["marriageIntentions.marriageTimeline"] = payload.marriageTimeline;
      }
      if (payload.involveFamily) {
        profileUpdates["marriageIntentions.involveFamily"] = String(payload.involveFamily).trim();
      }


      // faith--
      const faith = payload.faith;

      if (faith) {
        if (!Array.isArray(faith)) {
          throw new ApiError(400, "Faith must be an array.");
        }

        const isValid = faith.every((item) => FAITH.includes(item));
        if (!isValid) {
          throw new ApiError(400, `Faith items must be chosen from: ${FAITH.join(", ")}`);
        }
      }
      profileUpdates.faith = faith;



      // religious Practices--
      const religiousPractices = payload.religiousPractices;
      if (religiousPractices) {
        if (!Array.isArray(religiousPractices)) {
          throw new ApiError(400, "Religious Practices must be an array.");
        }
        const isValid = religiousPractices.every((item) => RELIGIOUS_PRACTICES.includes(item));
        if (!isValid) {
          throw new ApiError(400, `Religious Practices must be chosen from: ${RELIGIOUS_PRACTICES.join(", ")}`);
        }
      }
      profileUpdates.religiousPractices = religiousPractices;


      break;

    case 6: {
      const raw = payload || {};

      // Extract lifestyle fields
      const lifestyle = {};
      if (typeof raw.halalFood === "boolean") lifestyle.halalFood = raw.halalFood;
      if (typeof raw.smoking === "boolean") lifestyle.smoking = raw.smoking;
      if (typeof raw.alcohol === "boolean") lifestyle.alcohol = raw.alcohol;

      if (Object.keys(lifestyle).length > 0) {
        profileUpdates.lifestyle = lifestyle;
      }

      // Extract aboutYou fields
      const aboutYou = {};
      if (typeof raw.bornMuslim === "boolean") aboutYou.bornMuslim = raw.bornMuslim;
      if (typeof raw.haveChildren === "boolean") aboutYou.haveChildren = raw.haveChildren;
      if (typeof raw.relocateAbroad === "boolean") aboutYou.relocateAbroad = raw.relocateAbroad;

      if (Object.keys(aboutYou).length > 0) {
        profileUpdates.aboutYou = aboutYou;
      }


      // personalityTraits
      profileUpdates.personalityTraits = Array.isArray(payload.personalityTraits)
        ? payload.personalityTraits
        : [];



      // interests
      profileUpdates.interests = {
        cultural: Array.isArray(payload.cultural) ? payload.cultural : [],
        foodDrinks: Array.isArray(payload.foodDrinks) ? payload.foodDrinks : [],
        sports: Array.isArray(payload.sports) ? payload.sports : [],
        fashion: Array.isArray(payload.fashion) ? payload.fashion : [],
        activities: Array.isArray(payload.activities) ? payload.activities : [],
      };

      break;
    }




    //bio
    case 7: {
      const explicitAboutMe =
        typeof payload.aboutMe === "string" ? payload.aboutMe.trim() : payload.aboutMe;

      // Check if user requested AI generation or provided no manual aboutMe with AI flag
      if (
        payload.generateAi ||
        payload.useAi ||
        payload.isAiGenerated ||
        (!explicitAboutMe && payload.generateAi !== false && payload.aboutMe === undefined)
      ) {
        aiBioResult = await generateAiBioForUser(userId, {
          tone: payload.tone,
          keywords: payload.keywords,
        });
        profileUpdates.aboutMe = explicitAboutMe || aiBioResult.bio;
      } else {
        profileUpdates.aboutMe = explicitAboutMe;
      }
      break;
    }

    case 8: {
      const uploadedFiles = Array.isArray(req.files) ? req.files : [];

      if (uploadedFiles.length > 0) {
        profileUpdates.images = uploadedFiles.map(
          (file) => `/public/upload/${file.filename}`
        );
      }

      break;
    }

    // Step 9: Send phone / WhatsApp OTP (demo mode returns code in response)
    case 9: {
      // If code is provided directly in step 9, verify it immediately
      if (payload.code) {
        const phone = payload.phone || user.phone;
        if (!phone) throw new ApiError(400, "Phone number is required");
        await verifyOtp(phone, "phone_verification", payload.code);
        user.isPhoneVerified = true;
        user.onboardingStep = Math.max(user.onboardingStep || 1, nextStep);
        await user.save({ validateBeforeSave: false });
        break;
      }

      // Codes switched off: keep the number (unverified) and move past step 10
      if (!signupOtpOn()) {
        user.phone = requireString(payload.phone, "Phone");
        user.onboardingStep = Math.max(user.onboardingStep || 1, 11);
        await user.save({ validateBeforeSave: false });
        return res.status(200).json(new ApiResponse(200, { otpRequired: false, phone: user.phone, currentStep: 9, nextStep: 11 }, "Phone number saved"));
      }

      // Generate and return code in response (demo mode)
      const phone = requireString(payload.phone, "Phone");
      const code = await issueOtp(phone, "phone_verification");
      const delivered = await deliverOtp(phone, code, "phone_verification");
      const devCode = process.env.NODE_ENV === "production" ? null : delivered;
      user.phone = phone;
      await user.save({ validateBeforeSave: false });
      return res.status(200).json(
        new ApiResponse(
          200,
          {
            devCode,
            code: process.env.NODE_ENV === "production" ? undefined : code,
            phone,
            otpRequired: true,
            currentStep: 9,
            nextStep: 10,
          },
          "WhatsApp verification code sent"
        )
      );
    }

    // Step 10: Verify phone / WhatsApp OTP code
    case 10: {
      const code = requireString(payload.code, "Verification code");
      const phone = payload.phone || user.phone;
      if (!phone) throw new ApiError(400, "Phone number has not been set");
      await verifyOtp(phone, "phone_verification", code);
      user.isPhoneVerified = true;
      user.onboardingStep = Math.max(user.onboardingStep || 1, nextStep);
      await user.save({ validateBeforeSave: false });
      break;
    }

    case 11: {
      // Step 11: Location selection (country only or coordinates object { longitude, latitude, distance })
      if (payload.country) {
        profileUpdates.country = payload.country;
      }
      if (payload.city) {
        profileUpdates.city = payload.city;
      }

      const rawLat = payload.latitude !== undefined ? payload.latitude : payload.lat;
      const rawLng =
        payload.longitude !== undefined
          ? payload.longitude
          : payload.lng !== undefined
          ? payload.lng
          : payload.longi;
      const rawDist = payload.distance;

      if (rawLat !== undefined && rawLng !== undefined) {
        const lat = Number(rawLat);
        const lng = Number(rawLng);
        const dist = rawDist !== undefined ? Number(rawDist) : undefined;
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
          profileUpdates.location = {
            type: "Point",
            coordinates: {
              longitude: lng,
              latitude: lat,
              ...(Number.isFinite(dist) ? { distance: dist } : {}),
            },
          };
        }
      }
      break;
    }

    default:
      break;
  }

  // Update Profile document for steps 5-27
  if (stepNumber !== 4) {
    profile = await Profile.findOneAndUpdate(
      { userId },
      { $set: profileUpdates },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    );
  }

  // Sync user step progression
  if (user && (user.onboardingStep || 1) < nextStep) {
    user.onboardingStep = nextStep;
    await user.save({ validateBeforeSave: false });
  }

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        step: nextStep,
        profile,
        ...(aiBioResult ? { aiBio: aiBioResult } : {}),
      },
      `Step ${stepNumber} saved successfully`
    )
  );
});

/**
 * POST /api/v1/onboarding/complete
 * Finalize onboarding, compute completeness score, and prepare profile for moderation
 */
export const completeOnboarding = asyncHandler(async (req, res) => {
  const userId = req.user._id;

  const [user, profile, preference, photos] = await Promise.all([
    User.findById(userId),
    Profile.findOne({ userId }),
    PartnerPreference.findOne({ userId }),
    ProfilePhoto.find({ userId, isApproved: true }),
  ]);

  if (!user || !profile) {
    throw new ApiError(400, "Incomplete profile. Please complete the required steps.");
  }

  const score = computeCompleteness({
    profile,
    photoCount: photos.length,
    preference: Boolean(preference),
  });

  profile.completeness = score;
  profile.isOnboardingCompleted = true;
  profile.profileStatus = PROFILE_STATUS.PENDING;
  await profile.save();

  user.isOnboardingComplete = true;
  user.onboardingStep = 27;
  await user.save({ validateBeforeSave: false });

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        user: {
          _id: user._id,
          fullName: user.fullName,
          isOnboardingComplete: user.isOnboardingComplete,
        },
        profile,
        completeness: score,
      },
      "Onboarding completed successfully! Your profile is now being reviewed."
    )
  );
});

/**
 * DELETE /api/v1/onboarding/images
 * DELETE /api/v1/onboarding/images/:filename
 * Delete an onboarding image one by one from profile.images and disk
 */
export const deleteOnboardingImage = asyncHandler(async (req, res) => {
  const userId = req.user._id;

  const target =
    req.body?.imageUrl ||
    req.body?.image ||
    req.body?.filename ||
    req.query?.imageUrl ||
    req.query?.filename ||
    req.params?.filename;

  const targetIndex =
    req.body?.index !== undefined
      ? Number(req.body.index)
      : req.query?.index !== undefined
        ? Number(req.query.index)
        : null;

  if (!target && targetIndex === null) {
    throw new ApiError(400, "Please provide an imageUrl, filename, or index to delete");
  }

  const profile = await Profile.findOne({ userId });
  if (!profile) {
    throw new ApiError(404, "Profile not found");
  }

  const images = Array.isArray(profile.images) ? [...profile.images] : [];
  if (images.length === 0) {
    throw new ApiError(400, "No images found in your profile to delete");
  }

  if ((profile.isOnboardingCompleted || profile.profileStatus === "published") && images.length <= 3) {
    throw new ApiError(400, "Published profiles must keep at least 3 photos", [], "MINIMUM_PHOTOS_REQUIRED");
  }

  let indexToDelete = -1;

  if (targetIndex !== null && Number.isInteger(targetIndex) && targetIndex >= 0 && targetIndex < images.length) {
    indexToDelete = targetIndex;
  } else if (target) {
    const cleanTarget = String(target).trim();
    const targetFilename = path.basename(cleanTarget);

    indexToDelete = images.findIndex((img) => {
      if (typeof img !== "string") return false;
      return (
        img === cleanTarget ||
        img.endsWith(cleanTarget) ||
        path.basename(img) === targetFilename
      );
    });
  }

  if (indexToDelete === -1) {
    throw new ApiError(404, "Image not found in your profile");
  }

  const [deletedImageUrl] = images.splice(indexToDelete, 1);
  profile.images = images;
  await profile.save({ validateBeforeSave: false });

  // Delete from disk if stored locally
  if (typeof deletedImageUrl === "string" && deletedImageUrl.includes("/public/upload/")) {
    const filename = path.basename(deletedImageUrl);
    const diskPath = path.join(process.cwd(), "public", "upload", filename);
    await fs.unlink(diskPath).catch(() => { });
  }

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        images: profile.images,
        deletedImage: deletedImageUrl,
      },
      "Image deleted successfully"
    )
  );
});

/**
 * POST /api/v1/onboarding/phone/send-code
 * Send phone / WhatsApp OTP code
 */
export const sendPhoneOtp = asyncHandler(async (req, res) => {
  const phone = requireString(req.body?.phone || req.user?.phone, "Phone");
  const code = await issueOtp(phone, "phone_verification");
  const delivered = await deliverOtp(phone, code, "phone_verification");
  const devCode = process.env.NODE_ENV === "production" ? null : delivered;

  if (req.user) {
    req.user.phone = phone;
    await req.user.save({ validateBeforeSave: false });
  }

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        devCode,
        code: process.env.NODE_ENV === "production" ? undefined : code,
        phone,
      },
      "WhatsApp verification code sent"
    )
  );
});

/**
 * POST /api/v1/onboarding/phone/verify-code
 * Verify phone / WhatsApp OTP code
 */
export const verifyPhoneOtp = asyncHandler(async (req, res) => {
  const phone = requireString(req.body?.phone || req.user?.phone, "Phone");
  const code = requireString(req.body?.code, "Verification code");

  await verifyOtp(phone, "phone_verification", code);

  if (req.user) {
    req.user.phone = phone;
    req.user.isPhoneVerified = true;
    req.user.onboardingStep = Math.max(req.user.onboardingStep || 1, 10);
    await req.user.save({ validateBeforeSave: false });
  }

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        phone,
        isPhoneVerified: true,
        verified: true,
      },
      "Phone number verified successfully"
    )
  );
});


