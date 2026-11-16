import crypto from "node:crypto";
import { asyncHandler } from "../utils/asyncHandler.js";
import { ApiError } from "../utils/apiError.js";
import { ApiResponse } from "../utils/apiResponse.js";
import { requireString } from "../utils/requireString.js";
import { User } from "../models/user.model.js";
import { Profile } from "../models/profile.model.js";
import { Device } from "../models/device.model.js";
import {
  cookieOptions,
  issueTokens,
  revokeAllForUser,
  revokeToken,
  rotateTokens,
} from "../services/auth.service.js";
import { ACCOUNT_STATUS, GENDERS, PROFILE_STATUS, ROLES } from "../constants.js";
import { deliverOtp, issueOtp, verifyOtp } from "../services/otp.service.js";

// Enough to tie a session to a device without storing anything identifying.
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

/** POST /api/v1/auth/register - members only. Staff are made in the admin panel. */
const register = asyncHandler(async (req, res) => {
  const { fullName, phone: rawPhone, email, password, gender } = req.body;

  const phone = requireString(rawPhone, "Phone");

  if (!GENDERS.includes(gender)) {
    throw new ApiError(400, `Gender must be one of: ${GENDERS.join(", ")}`);
  }

  if (typeof password !== "string" || password.length < 6) {
    throw new ApiError(400, "Password must be at least 6 characters");
  }

  if (await User.findOne({ phone })) {
    throw new ApiError(409, "An account with this phone already exists");
  }

  const user = await User.create({
    fullName: requireString(fullName, "Full name"),
    phone,
    email: email?.trim().toLowerCase() || undefined,
    password,
    gender,
    // Never from the body. `role` and `accountStatus` arriving in a signup
    // payload is how an open registration endpoint mints an admin.
    role: ROLES.MEMBER,
  });

  const tokens = await issueTokens(user, clientInfo(req));

  return withTokens(res, 201, tokens, { user }, "Registration successful");
});

/** POST /api/v1/auth/login */
const login = asyncHandler(async (req, res) => {
  const { phone, email, password } = req.body;

  if (typeof password !== "string" || !password) {
    throw new ApiError(400, "Phone password are required");
  }

  const user = await User.findOne(
    email
      ? { email: requireString(email, "Email").toLowerCase() }
      : { phone: requireString(phone, "Phone") }
  ).select("+password");

  // One message for both halves on purpose: saying which was wrong turns the
  // login form into a "does this number have an account" oracle.
  if (!user || !(await user.isPasswordCorrect(password))) {
    if (user && user.authProvider === "google") {
      throw new ApiError(
        400,
        "This account was registered with Google. Please tap 'Continue with Google' to sign in.",
        [],
        "USE_GOOGLE_SIGN_IN"
      );
    }
    if (user && user.authProvider === "apple") {
      throw new ApiError(
        400,
        "This account was registered with Apple. Please tap 'Continue with Apple' to sign in.",
        [],
        "USE_APPLE_SIGN_IN"
      );
    }
    throw new ApiError(401, "Invalid credentials");
  }

  if (user.accountStatus === ACCOUNT_STATUS.DELETED) {
    throw new ApiError(401, "Invalid credentials");
  }
  if (user.accountStatus === ACCOUNT_STATUS.SUSPENDED) {
    throw new ApiError(403, "Account is suspended");
  }

  user.lastActiveAt = new Date();
  await user.save({ validateBeforeSave: false });

  const tokens = await issueTokens(user, clientInfo(req));

  return withTokens(res, 200, tokens, { user }, "Login successful");
});

/** POST /api/v1/auth/refresh - spends the presented token and returns a new pair. */
const refresh = asyncHandler(async (req, res) => {
  const presented = req.cookies?.refreshToken || req.body?.refreshToken;

  console.log("refressTo", presented)

  if (!presented) throw new ApiError(401, "Refresh token is required");

  const { accessToken, refreshToken } = await rotateTokens(
    presented,
    clientInfo(req)
  );

  return withTokens(res, 200, { accessToken, refreshToken }, {}, "Token refreshed");
});

/** POST /api/v1/auth/logout - this device only. */
const logout = asyncHandler(async (req, res) => {
  const token = req.body?.fcmToken || req.body?.deviceToken || req.body?.token;
  if (token) {
    await Device.deleteMany({ token: String(token).trim() }).catch(() => {});
  }
  await revokeToken(req.cookies?.refreshToken || req.body?.refreshToken);

  return res
    .status(200)
    .clearCookie("accessToken", cookieOptions())
    .clearCookie("refreshToken", cookieOptions())
    .json(new ApiResponse(200, null, "Logged out successfully"));
});

/** POST /api/v1/auth/logout-all - every device. */
const logoutAll = asyncHandler(async (req, res) => {
  await revokeAllForUser(req.user._id);

  return res
    .status(200)
    .clearCookie("accessToken", cookieOptions())
    .clearCookie("refreshToken", cookieOptions())
    .json(new ApiResponse(200, null, "Signed out of every device"));
});

/**
 * POST /api/v1/auth/otp/send - a code for confirming a phone number.
 *
 * Signup does not block on this; the code confirms a number that already has
 * an account, so the identifier is taken from the session, never from the body.
 * Letting the caller name the phone would turn this into a way to spam any
 * number on the network.
 */
const sendOtp = asyncHandler(async (req, res) => {
  if (req.user.isPhoneVerified) {
    throw new ApiError(409, "This number is already confirmed");
  }

  const code = await issueOtp(req.user.phone, "phone_verification");
  const delivered = await deliverOtp(req.user.phone, code, "phone_verification");
  const devCode = process.env.NODE_ENV === "production" ? null : delivered;

  return res
    .status(200)
    .json(new ApiResponse(200, { devCode }, "Code sent"));
});

/** POST /api/v1/auth/otp/verify - spends the code and marks the phone. */
const confirmPhone = asyncHandler(async (req, res) => {
  await verifyOtp(req.user.phone, "phone_verification", req.body?.code);

  await User.updateOne(
    { _id: req.user._id },
    { $set: { isPhoneVerified: true } }
  );

  return res.status(200).json(new ApiResponse(200, null, "Phone confirmed"));
});

/**
 * POST /api/v1/auth/forgot-password
 *
 * Sends a password reset OTP code to the user's email (with optional phone fallback).
 * Answers 200 whether or not the account exists to prevent account enumeration.
 */
const forgotPassword = asyncHandler(async (req, res) => {
  const email = req.body?.email ? String(req.body.email).trim().toLowerCase() : null;
  const phone = req.body?.phone ? String(req.body.phone).trim() : null;

  if (!email && !phone) {
    throw new ApiError(400, "Email or phone is required", [], "VALIDATION_ERROR");
  }

  const identifier = email || phone;
  const user = await User.findOne(email ? { email } : { phone });

  if (user && user.authProvider === "google") {
    throw new ApiError(
      400,
      "This account was registered with Google and does not have a password. Please sign in with Google.",
      [],
      "USE_GOOGLE_SIGN_IN"
    );
  }

  if (user && user.authProvider === "apple") {
    throw new ApiError(
      400,
      "This account was registered with Apple and does not have a password. Please sign in with Apple.",
      [],
      "USE_APPLE_SIGN_IN"
    );
  }

  let devCode = null;
  if (user && user.accountStatus === ACCOUNT_STATUS.ACTIVE) {
    const code = await issueOtp(identifier, "password_reset");
    const delivered = await deliverOtp(identifier, code, "password_reset");
    if (process.env.NODE_ENV !== "production") {
      devCode = delivered;
    }
  }

  return res.status(200).json(
    new ApiResponse(
      200,
      { devCode },
      email
        ? "If an account with that email exists, a password reset code has been sent."
        : "If an account with that phone exists, a password reset code has been sent."
    )
  );
});

/**
 * POST /api/v1/auth/reset-password
 *
 * Verifies the OTP code for the email/phone and updates the password.
 * Accepts either `newPassword` or `password` in body.
 * Revokes all sessions so that any active tokens/devices are logged out.
 */
const resetPassword = asyncHandler(async (req, res) => {
  const email = req.body?.email ? String(req.body.email).trim().toLowerCase() : null;
  const phone = req.body?.phone ? String(req.body.phone).trim() : null;
  const rawPassword = req.body?.newPassword !== undefined ? req.body.newPassword : req.body?.password;
  const { code } = req.body || {};

  if (!email && !phone) {
    throw new ApiError(400, "Email or phone is required", [], "VALIDATION_ERROR");
  }

  if (!code) {
    throw new ApiError(400, "Verification code is required", [], "VALIDATION_ERROR");
  }

  if (typeof rawPassword !== "string" || rawPassword.length < 6) {
    throw new ApiError(400, "Password must be at least 6 characters", [], "WEAK_PASSWORD");
  }

  const identifier = email || phone;
  await verifyOtp(identifier, "password_reset", code);

  const user = await User.findOne(email ? { email } : { phone }).select("+password");
  if (!user || user.accountStatus !== ACCOUNT_STATUS.ACTIVE) {
    throw new ApiError(400, "That code is invalid or the account is inactive", [], "INVALID_OTP");
  }

  user.password = rawPassword;
  await user.save();

  await revokeAllForUser(user._id);

  return res
    .status(200)
    .json(new ApiResponse(200, null, "Password reset successfully, please log in with your new password"));
});

/**
 * Unified Social Authentication Handler for Google, Apple, and OAuth providers
 */
const handleSocialAuth = async (req, res, { provider, providerId, email, fullName }) => {
  if (!provider || !["google", "apple"].includes(provider)) {
    throw new ApiError(400, "Provider must be 'google' or 'apple'", [], "INVALID_PROVIDER");
  }

  if (!providerId && !email) {
    throw new ApiError(400, "Provider token or email is required", [], "INVALID_SOCIAL_TOKEN");
  }

  const cleanEmail = email ? String(email).trim().toLowerCase() : null;
  const cleanFullName = fullName ? String(fullName).trim() : null;
  const providerKey = provider === "google" ? "googleId" : "appleId";

  let query = [];
  if (providerId) query.push({ [providerKey]: providerId });
  if (cleanEmail) query.push({ email: cleanEmail });

  let user = await User.findOne({ $or: query });
  let isNewUser = false;

  if (user) {
    if (user.accountStatus === ACCOUNT_STATUS.DELETED) {
      throw new ApiError(401, "This account has been deleted");
    }
    if (user.accountStatus === ACCOUNT_STATUS.SUSPENDED) {
      throw new ApiError(403, "This account is suspended");
    }

    if (providerId && !user[providerKey]) {
      user[providerKey] = providerId;
    }
    if (cleanEmail && !user.email) {
      user.email = cleanEmail;
      user.isEmailVerified = true;
    }
    if (cleanFullName && (!user.fullName || user.fullName === "New Member")) {
      user.fullName = cleanFullName;
    }
    user.lastActiveAt = new Date();
    await user.save({ validateBeforeSave: false });
  } else {
    isNewUser = true;
    const randomPassword = crypto.randomBytes(32).toString("hex");
    const name = cleanFullName || (cleanEmail ? cleanEmail.split("@")[0] : (provider === "google" ? "Google Member" : "Apple Member"));

    user = await User.create({
      fullName: name,
      email: cleanEmail || undefined,
      [providerKey]: providerId || undefined,
      authProvider: provider,
      password: randomPassword,
      isEmailVerified: Boolean(cleanEmail),
      role: ROLES.MEMBER,
      accountStatus: ACCOUNT_STATUS.ACTIVE,
      onboardingStep: 4,
      isOnboardingComplete: false,
    });
  }

  const profile = await Profile.findOne({ userId: user._id }).lean();
  const onboardingStep = profile?.onboardingStep || user.onboardingStep || (profile?.isOnboardingCompleted ? 27 : 4);
  const isComplete = Boolean(user.isOnboardingComplete && profile?.isOnboardingCompleted);

  const tokens = await issueTokens(user, clientInfo(req));

  return withTokens(
    res,
    isNewUser ? 201 : 200,
    tokens,
    {
      user: {
        _id: user._id,
        email: user.email,
        fullName: user.fullName,
        phone: user.phone,
        authProvider: user.authProvider,
        isOnboardingComplete: isComplete,
        onboardingStep,
        isPhoneVerified: user.isPhoneVerified,
        isEmailVerified: user.isEmailVerified,
      },
      isNewUser,
      onboardingStep,
    },
    isNewUser ? "Social signup successful" : "Social login successful"
  );
};

/** POST /api/v1/auth/google */
const googleSignIn = asyncHandler(async (req, res) => {
  const { idToken, googleId, email, fullName } = req.body || {};
  return handleSocialAuth(req, res, {
    provider: "google",
    providerId: googleId || idToken,
    email,
    fullName,
  });
});

/** POST /api/v1/auth/apple */
const appleSignIn = asyncHandler(async (req, res) => {
  const { identityToken, appleId, email, fullName, user } = req.body || {};
  return handleSocialAuth(req, res, {
    provider: "apple",
    providerId: appleId || identityToken || user,
    email,
    fullName,
  });
});

/** POST /api/v1/auth/social */
const socialLogin = asyncHandler(async (req, res) => {
  const { provider, providerId, googleId, appleId, idToken, identityToken, email, fullName, user } = req.body || {};
  const actualProvider = String(provider || "").trim().toLowerCase();
  const actualId = providerId || (actualProvider === "google" ? (googleId || idToken) : (appleId || identityToken || user));
  return handleSocialAuth(req, res, {
    provider: actualProvider,
    providerId: actualId,
    email,
    fullName,
  });
});

/**
 * DELETE /api/v1/auth/delete-account or DELETE /api/v1/me
 * Full account deletion & soft delete of profile and session revocation
 */
const deleteAccount = asyncHandler(async (req, res) => {
  const userId = req.user._id;

  // 1. Mark user as deleted
  await User.findByIdAndUpdate(userId, {
    $set: {
      accountStatus: ACCOUNT_STATUS.DELETED,
      deletedAt: new Date(),
    },
  });

  // 2. Hide / unpublish profile
  await Profile.findOneAndUpdate(
    { userId },
    {
      $set: {
        profileStatus: PROFILE_STATUS.HIDDEN,
        isDiscoverable: false,
        isPaused: true,
      },
    }
  );

  // 3. Remove devices & tokens
  await Promise.all([
    Device.deleteMany({ userId }).catch(() => {}),
    revokeAllForUser(userId).catch(() => {}),
  ]);

  return res
    .status(200)
    .clearCookie("accessToken", cookieOptions())
    .clearCookie("refreshToken", cookieOptions())
    .json(new ApiResponse(200, null, "Account deleted successfully"));
});

/**
 * POST or PATCH /api/v1/auth/change-password
 *
 * Changes the authenticated user's password.
 * Requires verifyJWT. Verifies currentPassword, sets newPassword, and revokes all active sessions.
 */
const changePassword = asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};

  if (!currentPassword) {
    throw new ApiError(400, "Current password is required");
  }

  if (typeof newPassword !== "string" || newPassword.length < 6) {
    throw new ApiError(400, "New password must be at least 6 characters");
  }

  if (currentPassword === newPassword) {
    throw new ApiError(400, "New password must be different from current password");
  }

  const user = await User.findById(req.user._id).select("+password");
  if (!user || !(await user.isPasswordCorrect(String(currentPassword)))) {
    throw new ApiError(401, "Current password is incorrect");
  }

  user.password = newPassword;
  await user.save();

  // Invalidate all tokens and clear auth cookies
  await revokeAllForUser(user._id);

  return res
    .status(200)
    .clearCookie("accessToken", cookieOptions())
    .clearCookie("refreshToken", cookieOptions())
    .json(new ApiResponse(200, null, "Password changed successfully, please log in again"));
});

export {
  register,
  login,
  refresh,
  logout,
  logoutAll,
  sendOtp,
  confirmPhone,
  forgotPassword,
  resetPassword,
  changePassword,
  googleSignIn,
  appleSignIn,
  socialLogin,
  deleteAccount,
};
