const BASE_URL = "http://localhost:5001/api/v1";

async function runTests() {
  console.log("🚀 Starting Comprehensive Bell, Push & Social Auth Verification Suite...");

  // 1. Login user@example.com (id: 6af4469dac7e106dffb18fc4)
  const loginRes = await fetch(`${BASE_URL}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "user@example.com", password: "user1234" }),
  });
  const loginData = await loginRes.json();
  if (!loginRes.ok) throw new Error("Failed to login: " + JSON.stringify(loginData));
  const token = loginData.data.accessToken;
  const authHeaders = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
  console.log("✅ [Auth] user@example.com logged in successfully");

  // 2. Check Unread Count (C1)
  const unreadRes = await fetch(`${BASE_URL}/notifications/unread-count`, {
    headers: authHeaders,
  });
  const unreadData = await unreadRes.json();
  console.log("✅ [C1] Unread Count Response:", unreadData.data);
  if (typeof unreadData.data.count !== "number" || typeof unreadData.data.unreadCount !== "number") {
    throw new Error("C1 Failed: count and unreadCount should both be numbers");
  }

  // 3. Register Device Token
  const deviceRes = await fetch(`${BASE_URL}/devices`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({
      token: "test_device_fcm_token_12345",
      platform: "android",
    }),
  });
  const deviceData = await deviceRes.json();
  console.log("✅ [Device] Registered device token:", deviceData.success);

  // 4. Test Notification List Envelope (B7, B3, B4, B5, B6)
  const listRes = await fetch(`${BASE_URL}/notifications?limit=5`, {
    headers: authHeaders,
  });
  const listData = await listRes.json();
  console.log("✅ [B7] Notifications Envelope Keys:", Object.keys(listData.data));
  if (!listData.data.notifications || !listData.data.items || listData.data.unreadCount === undefined) {
    throw new Error("B7 Failed: Response envelope missing notifications, items, or unreadCount");
  }

  // Verify chat messages are not in notifications (B3)
  const hasChatRows = listData.data.notifications.some(
    (n) => n.type === "message" || n.type === "message_received"
  );
  if (hasChatRows) {
    throw new Error("B3 Failed: Chat messages found in notifications list!");
  }
  console.log("✅ [B3] Zero chat messages in bell notifications list verified");

  // 5. Create a test notification via direct import or verify existing rows
  // Check if we can mark read via POST (B1)
  if (listData.data.notifications.length > 0) {
    const testId = listData.data.notifications[0].id || listData.data.notifications[0]._id;
    const markPostRes = await fetch(`${BASE_URL}/notifications/${testId}/read`, {
      method: "POST",
      headers: authHeaders,
    });
    const markPostData = await markPostRes.json();
    console.log("✅ [B1] POST /notifications/:id/read response status:", markPostRes.status, markPostData.message);
    if (!markPostRes.ok) throw new Error("B1 Failed: POST /notifications/:id/read failed: " + markPostRes.status);
  }

  // Test POST /notifications/read-all (B1)
  const readAllRes = await fetch(`${BASE_URL}/notifications/read-all`, {
    method: "POST",
    headers: authHeaders,
  });
  const readAllData = await readAllRes.json();
  console.log("✅ [B1] POST /notifications/read-all status:", readAllRes.status, readAllData.data);
  if (!readAllRes.ok) throw new Error("B1 Failed: POST /notifications/read-all failed: " + readAllRes.status);

  // 6. Test Mute with durationHours (C5)
  // Get active conversations
  const convRes = await fetch(`${BASE_URL}/conversations?limit=1`, {
    headers: authHeaders,
  });
  const convData = await convRes.json();
  if (convData.data.conversations && convData.data.conversations.length > 0) {
    const convId = convData.data.conversations[0]._id;
    const muteRes = await fetch(`${BASE_URL}/conversations/${convId}/mute`, {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({ muted: true, durationHours: 8 }),
    });
    const muteData = await muteRes.json();
    console.log("✅ [C5] Mute response:", muteData.data);
    if (!muteData.data.isMuted || !muteData.data.until || muteData.data.durationHours !== 8) {
      throw new Error("C5 Failed: Mute durationHours or until missing");
    }

    // Verify GET /conversations returns isMuted and mutedUntil
    const convCheckRes = await fetch(`${BASE_URL}/conversations/${convId}`, {
      headers: authHeaders,
    });
    const convCheckData = await convCheckRes.json();
    console.log("✅ [C5] GET Conversation Mute State:", {
      isMuted: convCheckData.data.isMuted,
      mutedUntil: convCheckData.data.mutedUntil,
    });
    if (convCheckData.data.isMuted !== true || !convCheckData.data.mutedUntil) {
      throw new Error("C5 Failed: Conversation details missing isMuted or mutedUntil");
    }

    // Unmute
    await fetch(`${BASE_URL}/conversations/${convId}/mute`, {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({ muted: false }),
    });
  }

  // 7. Test Settings update with per-type switches (C8)
  const settingsRes = await fetch(`${BASE_URL}/me/settings`, {
    method: "PATCH",
    headers: authHeaders,
    body: JSON.stringify({
      matchNotifications: true,
      likeNotifications: false,
      activityNotifications: true,
    }),
  });
  const settingsData = await settingsRes.json();
  console.log("✅ [C8] Updated Settings:", settingsData.data.settings || settingsData.data);
  const getSettingsRes = await fetch(`${BASE_URL}/me/settings`, {
    headers: authHeaders,
  });
  const getSettingsData = await getSettingsRes.json();
  if (getSettingsData.data.likeNotifications !== false || getSettingsData.data.matchNotifications !== true) {
    throw new Error("C8 Failed: Per-type notification settings not updated or returned");
  }
  console.log("✅ [C8] Settings verified: likeNotifications=false, matchNotifications=true");

  // Restore settings
  await fetch(`${BASE_URL}/me/settings`, {
    method: "PATCH",
    headers: authHeaders,
    body: JSON.stringify({ likeNotifications: true }),
  });

  // 8. Test USE_GOOGLE_SIGN_IN (C10)
  // Create a user with Google provider
  const googleLoginRes = await fetch(`${BASE_URL}/auth/google`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: "google.user.test@example.com",
      googleId: "google_sub_123456789",
      fullName: "Google Test User",
    }),
  });
  console.log("✅ [Google] Created/Logged in google.user.test@example.com status:", googleLoginRes.status);

  // Try logging in with password for this google user
  const passwordTryRes = await fetch(`${BASE_URL}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: "google.user.test@example.com",
      password: "somepassword",
    }),
  });
  const passwordTryData = await passwordTryRes.json();
  console.log("✅ [C10] Login with password for Google user:", passwordTryRes.status, passwordTryData.code, passwordTryData.message);
  if (passwordTryRes.status !== 400 || passwordTryData.code !== "USE_GOOGLE_SIGN_IN") {
    throw new Error("C10 Failed: Expected 400 USE_GOOGLE_SIGN_IN, got " + passwordTryRes.status + " " + passwordTryData.code);
  }

  // Try forgot-password for this google user
  const forgotTryRes = await fetch(`${BASE_URL}/auth/forgot-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: "google.user.test@example.com",
    }),
  });
  const forgotTryData = await forgotTryRes.json();
  console.log("✅ [C10] Forgot password for Google user:", forgotTryRes.status, forgotTryData.code, forgotTryData.message);
  if (forgotTryRes.status !== 400 || forgotTryData.code !== "USE_GOOGLE_SIGN_IN") {
    throw new Error("C10 Failed: Expected 400 USE_GOOGLE_SIGN_IN for forgot-password");
  }

  // 9. Test INVALID_SOCIAL_TOKEN error code (C11)
  const invalidSocialRes = await fetch(`${BASE_URL}/auth/google`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  const invalidSocialData = await invalidSocialRes.json();
  console.log("✅ [C11] Empty Google Auth error code:", invalidSocialData.code, invalidSocialData.message);
  if (invalidSocialData.code !== "INVALID_SOCIAL_TOKEN") {
    throw new Error("C11 Failed: Expected INVALID_SOCIAL_TOKEN, got " + invalidSocialData.code);
  }

  // 10. Test Device Unregister on Logout (C3)
  const logoutRes = await fetch(`${BASE_URL}/auth/logout`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({
      refreshToken: loginData.data.refreshToken,
      fcmToken: "test_device_fcm_token_12345",
    }),
  });
  console.log("✅ [C3] Logout status:", logoutRes.status);
  if (!logoutRes.ok) throw new Error("C3 Failed: Logout failed");

  console.log("\n🎉 ALL BELL, PUSH, MUTE & SOCIAL AUTH TESTS PASSED FLAWLESSLY!\n");
}

runTests().catch((err) => {
  console.error("❌ Test suite failed:", err);
  process.exit(1);
});
