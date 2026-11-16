const fetch = globalThis.fetch;
import { initFirebase, sendPushNotification, getChannelForType, NOTIFICATION_CHANNELS } from "../src/services/fcm.service.js";

const BASE_URL = "http://localhost:5001/api/v1";

async function runTests() {
  console.log("🚀 Testing FCM & Push Notification Setup...");
  let passed = 0;
  let failed = 0;

  function assert(condition, name, extra = "") {
    if (condition) {
      console.log(`  ✅ PASS: ${name}`);
      passed++;
    } else {
      console.error(`  ❌ FAIL: ${name} ${extra}`);
      failed++;
    }
  }

  // 1. Channel mapping test
  assert(getChannelForType("message_received") === "channel_chat", "Message type maps to channel_chat");
  assert(getChannelForType("match_created") === "channel_matches", "Match type maps to channel_matches");
  assert(getChannelForType("complement_received") === "channel_matches", "Compliment type maps to channel_matches");
  assert(getChannelForType("like_received") === "channel_activity", "Like type maps to channel_activity");

  // 2. Login as user@example.com
  const loginRes = await fetch(`${BASE_URL}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "user@example.com", password: "user1234" }),
  });
  const loginJson = await loginRes.json();
  assert(loginJson.success, "Login as user@example.com succeeds");
  const token = loginJson.data?.accessToken;
  const userAId = loginJson.data?.user?._id;

  // 3. Register device token on POST /api/v1/devices
  const fakeToken1 = "fcm_test_token_" + Date.now();
  const regRes = await fetch(`${BASE_URL}/devices`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      token: fakeToken1,
      platform: "android",
    }),
  });
  const regJson = await regRes.json();
  assert(regJson.success && regJson.data?.token === fakeToken1, "POST /api/v1/devices registers Android device token");

  // 4. Test alias POST /api/v1/devices/fcm-token
  const fakeToken2 = "fcm_alias_token_" + Date.now();
  const aliasRes = await fetch(`${BASE_URL}/devices/fcm-token`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      fcmToken: fakeToken2,
      platform: "android",
    }),
  });
  const aliasJson = await aliasRes.json();
  assert(aliasJson.success && aliasJson.data?.token === fakeToken2, "POST /api/v1/devices/fcm-token registers token via alias");

  // 5. Test sendPushNotification function gracefully handles mock environment
  const pushRes = await sendPushNotification({
    userIds: [userAId],
    type: "message_received",
    title: "Amina R.",
    body: "Assalamu Alaikum! How are you?",
    data: { conversationId: "mock_conv_123", senderId: "mock_sender_456" },
  });
  assert(typeof pushRes === "object", "sendPushNotification returns result object safely without throwing");

  // 6. Test Unregister device
  const unregRes = await fetch(`${BASE_URL}/devices/${fakeToken1}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
  });
  const unregJson = await unregRes.json();
  assert(unregJson.success, "DELETE /api/v1/devices/:token unregisters device token");

  const unregAliasRes = await fetch(`${BASE_URL}/devices`, {
    method: "DELETE",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ token: fakeToken2 }),
  });
  const unregAliasJson = await unregAliasRes.json();
  assert(unregAliasJson.success, "DELETE /api/v1/devices with body unregisters device token");

  console.log(`\n========================================`);
  console.log(`FCM SETUP TEST SUMMARY: ${passed} PASSED, ${failed} FAILED`);
  console.log(`========================================\n`);

  if (failed > 0) process.exit(1);
  else process.exit(0);
}

runTests().catch((err) => {
  console.error("Test error:", err);
  process.exit(1);
});
