import { asyncHandler } from "../utils/asyncHandler.js";
import { ApiError } from "../utils/apiError.js";
import { ApiResponse } from "../utils/apiResponse.js";
import { Device } from "../models/device.model.js";

/** POST /api/v1/devices - Register or update a device push token */
export const registerDevice = asyncHandler(async (req, res) => {
  const rawToken = req.body?.token || req.body?.fcmToken || req.body?.deviceToken;
  const platform = req.body?.platform;

  if (!rawToken || !String(rawToken).trim()) {
    throw new ApiError(400, "Device token is required (field: token or fcmToken)");
  }

  const cleanToken = String(rawToken).trim();
  const validPlatform = ["android", "ios", "web"].includes(platform) ? platform : "android";

  // Reassign token to current user if previously associated with another user on this device
  await Device.deleteMany({ token: cleanToken, userId: { $ne: req.user._id } });

  const device = await Device.findOneAndUpdate(
    { userId: req.user._id, token: cleanToken },
    {
      $set: {
        platform: validPlatform,
        lastActiveAt: new Date(),
      },
    },
    { upsert: true, new: true }
  );

  return res
    .status(200)
    .json(new ApiResponse(200, device, "Device registered successfully"));
});

/** DELETE /api/v1/devices/:token - Unregister a device token on logout */
export const unregisterDevice = asyncHandler(async (req, res) => {
  const token = req.params.token || req.body?.token || req.body?.fcmToken;
  if (!token) {
    throw new ApiError(400, "Device token is required to unregister");
  }

  await Device.deleteOne({ userId: req.user._id, token: String(token).trim() });

  return res
    .status(200)
    .json(new ApiResponse(200, null, "Device unregistered successfully"));
});

