import fs from "node:fs";
import path from "node:path";
import { initializeApp, cert, getApps } from "firebase-admin/app";
import { getMessaging } from "firebase-admin/messaging";
import { Device } from "../models/device.model.js";

let messagingInstance = null;
let isConfigured = false;

/**
 * Android Notification Channel Mapping
 * Matching the Flutter client notification channels
 */
export const NOTIFICATION_CHANNELS = {
  CHAT: "channel_chat", // 1-on-1 Messages & Calls (High priority)
  MATCHES: "channel_matches", // Mutual Matches & Direct Compliments (High priority)
  ACTIVITY: "channel_activity", // Likes, Views, Moderation & Support (Normal priority)
};

/**
 * Maps application notification types to the appropriate Android notification channel
 */
export const getChannelForType = (type) => {
  switch (type) {
    case "message":
    case "message_received":
      return NOTIFICATION_CHANNELS.CHAT;
    case "match":
    case "match_created":
    case "compliment":
    case "complement_received":
      return NOTIFICATION_CHANNELS.MATCHES;
    case "like":
    case "like_received":
    case "feed_like":
    case "feed_comment":
    case "feed_reply":
    case "support_reply":
    case "ticket_updated":
    case "profile_approved":
    case "profile_rejected":
    case "verification_approved":
    case "verification_rejected":
    case "system":
    default:
      return NOTIFICATION_CHANNELS.ACTIVITY;
  }
};

/**
 * Initializes the Firebase Admin SDK if credentials are present
 */
export const initFirebase = () => {
  if (getApps().length > 0) {
    messagingInstance = getMessaging();
    isConfigured = true;
    return messagingInstance;
  }

  try {
    let serviceAccount = null;

    // 1. Check path specified in .env or default project root file
    const customPath = process.env.FIREBASE_SERVICE_ACCOUNT_PATH;
    const defaultPath = path.resolve(process.cwd(), "firebase-service-account.json");

    if (customPath && fs.existsSync(path.resolve(process.cwd(), customPath))) {
      const fullPath = path.resolve(process.cwd(), customPath);
      const raw = fs.readFileSync(fullPath, "utf-8");
      serviceAccount = JSON.parse(raw);
      console.log(`🔥 [FCM] Loaded Firebase credentials from ${customPath}`);
    } else if (fs.existsSync(defaultPath)) {
      const raw = fs.readFileSync(defaultPath, "utf-8");
      serviceAccount = JSON.parse(raw);
      console.log(`🔥 [FCM] Loaded Firebase credentials from default firebase-service-account.json`);
    } else if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
      // 2. Check JSON string in environment variable
      serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
      console.log(`🔥 [FCM] Loaded Firebase credentials from FIREBASE_SERVICE_ACCOUNT_JSON env`);
    } else if (
      process.env.FIREBASE_PROJECT_ID &&
      process.env.FIREBASE_CLIENT_EMAIL &&
      process.env.FIREBASE_PRIVATE_KEY
    ) {
      // 3. Check individual environment variables
      serviceAccount = {
        projectId: process.env.FIREBASE_PROJECT_ID,
        clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
        privateKey: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, "\n"),
      };
      console.log(`🔥 [FCM] Loaded Firebase credentials from individual env vars`);
    }

    if (serviceAccount) {
      initializeApp({
        credential: cert(serviceAccount),
      });
      messagingInstance = getMessaging();
      isConfigured = true;
      console.log("✅ [FCM] Firebase Cloud Messaging initialized successfully!");
      return messagingInstance;
    }

    console.log(
      "ℹ️ [FCM] Push notifications disabled: No Firebase credentials found. (Add firebase-service-account.json to root or set FIREBASE_SERVICE_ACCOUNT_PATH in .env to enable real Android push notifications)"
    );
    return null;
  } catch (err) {
    console.error("⚠️ [FCM] Failed to initialize Firebase Admin:", err.message);
    return null;
  }
};

/**
 * Converts all payload values to string as required by FCM data specification
 */
const stringifyDataValues = (raw = {}) => {
  const result = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v !== undefined && v !== null) {
      if (typeof v === "object") {
        result[k] = JSON.stringify(v);
      } else {
        result[k] = String(v);
      }
    }
  }
  return result;
};

/**
 * Dispatches an FCM push notification to all devices owned by target users
 *
 * @param {Object} options
 * @param {string|string[]} options.userIds - Target User ObjectId(s)
 * @param {string} options.type - Notification type (e.g. "message_received", "match_created")
 * @param {string} options.title - Notification title shown in Android system tray
 * @param {string} options.body - Notification body text
 * @param {Object} [options.data] - Custom data payload passed to the app
 * @param {number} [options.badge] - App icon badge count (iOS / Android supported launchers)
 */
export const sendPushNotification = async ({
  userIds,
  type = "general",
  title = "Find A Nikah",
  body = "",
  data = {},
  badge,
}) => {
  if (!messagingInstance && !initFirebase()) {
    return { success: false, reason: "NOT_CONFIGURED" };
  }

  try {
    const targetIds = Array.isArray(userIds) ? userIds : [userIds];
    if (!targetIds.length) return { success: false, reason: "NO_RECIPIENTS" };

    // Find all registered devices for these users
    const devices = await Device.find({ userId: { $in: targetIds } })
      .select("token platform userId")
      .lean();

    if (!devices.length) {
      return { success: false, reason: "NO_REGISTERED_DEVICES" };
    }

    const channelId = getChannelForType(type);
    const isPriorityHigh =
      channelId === NOTIFICATION_CHANNELS.CHAT ||
      channelId === NOTIFICATION_CHANNELS.MATCHES;

    const dataPayload = {
      type: String(type),
      channelId,
      click_action: "FLUTTER_NOTIFICATION_CLICK",
      ...stringifyDataValues(data),
    };

    // Construct individual message for each device
    const messages = devices.map((device) => ({
      token: device.token,
      notification: {
        title: String(title),
        body: String(body),
      },
      data: dataPayload,
      android: {
        priority: isPriorityHigh ? "high" : "normal",
        notification: {
          channelId,
          sound: "default",
          defaultSound: true,
          defaultVibrateTimings: true,
          clickAction: "FLUTTER_NOTIFICATION_CLICK",
          notificationCount: typeof badge === "number" ? badge : undefined,
        },
      },
      apns: {
        payload: {
          aps: {
            alert: {
              title: String(title),
              body: String(body),
            },
            sound: "default",
            badge: typeof badge === "number" ? badge : undefined,
            ...(data?.conversationId ? { "thread-id": String(data.conversationId) } : {}),
          },
        },
      },
    }));

    const response = await messagingInstance.sendEach(messages);

    const staleTokens = [];
    response.responses.forEach((resp, idx) => {
      if (!resp.success) {
        const error = resp.error;
        const errCode = error?.code || "";
        if (
          errCode === "messaging/registration-token-not-registered" ||
          errCode === "messaging/invalid-registration-token"
        ) {
          staleTokens.push(messages[idx].token);
        } else {
          console.warn(
            `⚠️ [FCM] Send error to token ${messages[idx].token.slice(0, 10)}...:`,
            error?.message
          );
        }
      }
    });

    if (staleTokens.length > 0) {
      await Device.deleteMany({ token: { $in: staleTokens } }).catch(() => {});
      console.log(`🧹 [FCM] Pruned ${staleTokens.length} expired or invalid device token(s)`);
    }

    const successCount = response.successCount;
    return {
      success: successCount > 0,
      successCount,
      failureCount: response.failureCount,
    };
  } catch (err) {
    console.error(`⚠️ [FCM] Push dispatch failed (${type}):`, err.message);
    return { success: false, error: err.message };
  }
};

/**
 * Dispatches a silent, data-only FCM push (no alert / notification payload)
 * Used for background sync: message_deleted, conversation_read, etc.
 *
 * @param {Object} options
 * @param {string|string[]} options.userIds - Target User ObjectId(s)
 * @param {Object} options.data - Key-value map of string data
 */
export const sendDataOnlyPush = async ({ userIds, data = {} }) => {
  if (!messagingInstance && !initFirebase()) {
    return { success: false, reason: "NOT_CONFIGURED" };
  }

  try {
    const targetIds = Array.isArray(userIds) ? userIds : [userIds];
    if (!targetIds.length) return { success: false, reason: "NO_RECIPIENTS" };

    const devices = await Device.find({ userId: { $in: targetIds } })
      .select("token platform userId")
      .lean();

    if (!devices.length) {
      return { success: false, reason: "NO_REGISTERED_DEVICES" };
    }

    const dataPayload = stringifyDataValues(data);

    const messages = devices.map((device) => ({
      token: device.token,
      data: dataPayload,
      android: {
        priority: "high",
      },
      apns: {
        headers: {
          "apns-priority": "5",
          "apns-push-type": "background",
        },
        payload: {
          aps: {
            "content-available": 1,
            ...(data?.conversationId ? { "thread-id": String(data.conversationId) } : {}),
          },
        },
      },
    }));

    const response = await messagingInstance.sendEach(messages);

    const staleTokens = [];
    response.responses.forEach((resp, idx) => {
      if (!resp.success) {
        const error = resp.error;
        const errCode = error?.code || "";
        if (
          errCode === "messaging/registration-token-not-registered" ||
          errCode === "messaging/invalid-registration-token"
        ) {
          staleTokens.push(messages[idx].token);
        }
      }
    });

    if (staleTokens.length > 0) {
      await Device.deleteMany({ token: { $in: staleTokens } }).catch(() => {});
    }

    return {
      success: response.successCount > 0,
      successCount: response.successCount,
      failureCount: response.failureCount,
    };
  } catch (err) {
    console.warn("⚠️ [FCM] Silent data-only push failed:", err.message);
    return { success: false, error: err.message };
  }
};

