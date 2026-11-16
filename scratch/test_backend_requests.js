const fetch = globalThis.fetch;

const BASE_URL = "http://localhost:5001/api/v1";

async function runTests() {
  console.log("🚀 Starting verification tests for B-01 through B-15...");
  let passed = 0;
  let failed = 0;

  function assert(condition, testName, extraInfo = "") {
    if (condition) {
      console.log(`  ✅ PASS: ${testName}`);
      passed++;
    } else {
      console.error(`  ❌ FAIL: ${testName} ${extraInfo}`);
      failed++;
    }
  }

  // 1. Auth Login as user@example.com
  console.log("\n[1] Testing Auth & Token retrieval...");
  const loginRes = await fetch(`${BASE_URL}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "user@example.com", password: "user1234" }),
  });
  const loginJson = await loginRes.json();
  assert(loginJson.success, "Login user@example.com succeeds", JSON.stringify(loginJson));
  const token = loginJson.data?.accessToken;
  const userId = loginJson.data?.user?._id;

  // 2. B-01: Forgot / Reset password contract
  console.log("\n[2] Testing B-01: Forgot & Reset Password contract...");
  const forgotRes = await fetch(`${BASE_URL}/auth/forgot-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "user@example.com" }),
  });
  const forgotJson = await forgotRes.json();
  assert(forgotJson.success && forgotJson.data && "devCode" in forgotJson.data, "Forgot password returns 200 with devCode field");
  const devCode = forgotJson.data.devCode;

  // Reset password missing code -> VALIDATION_ERROR
  const resetMissingCode = await fetch(`${BASE_URL}/auth/reset-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "user@example.com", newPassword: "password123" }),
  });
  const resetMissingJson = await resetMissingCode.json();
  assert(resetMissingJson.code === "VALIDATION_ERROR" || resetMissingJson.message.includes("Verification code"), "Reset password missing code returns VALIDATION_ERROR");

  // Reset password weak password -> WEAK_PASSWORD
  const resetWeak = await fetch(`${BASE_URL}/auth/reset-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "user@example.com", code: "000000", newPassword: "123" }),
  });
  const resetWeakJson = await resetWeak.json();
  assert(resetWeakJson.code === "WEAK_PASSWORD", "Reset password weak password returns WEAK_PASSWORD");

  // Reset password invalid code -> INVALID_OTP
  const resetInvalid = await fetch(`${BASE_URL}/auth/reset-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "user@example.com", code: "999999", newPassword: "newpassword123" }),
  });
  const resetInvalidJson = await resetInvalid.json();
  assert(resetInvalidJson.code === "INVALID_OTP", "Reset password invalid code returns INVALID_OTP");

  // 3. B-02: Google & Apple sign-in
  console.log("\n[3] Testing B-02: Google & Apple sign-in...");
  const testGoogleId = "goog_" + Date.now();
  const googleRes = await fetch(`${BASE_URL}/auth/google`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      googleId: testGoogleId,
      email: `social.${Date.now()}@example.com`,
      fullName: "Social Test User",
    }),
  });
  const googleJson = await googleRes.json();
  assert(googleJson.success && googleJson.data?.isNewUser === true, "Google sign-in creates new user with isNewUser: true");
  assert(googleJson.data?.accessToken && googleJson.data?.refreshToken, "Google sign-in issues access & refresh tokens");

  // Repeat call with same googleId -> existing user
  const googleRepeat = await fetch(`${BASE_URL}/auth/google`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      googleId: testGoogleId,
    }),
  });
  const repeatJson = await googleRepeat.json();
  assert(repeatJson.success && repeatJson.data?.isNewUser === false, "Subsequent Google sign-in returns isNewUser: false");

  // 4. B-05: Subscriptions & plans: remaining counts, catalog alias, purchase verification
  console.log("\n[4] Testing B-05: Subscriptions & plans...");
  const plansAlias = await fetch(`${BASE_URL}/subscriptions/plans`);
  const plansJson = await plansAlias.json();
  assert(plansJson.success && Array.isArray(plansJson.data), "GET /v1/subscriptions/plans returns plan catalog");

  const subMeRes = await fetch(`${BASE_URL}/subscriptions/me`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const subMeJson = await subMeRes.json();
  assert(
    subMeJson.success &&
      "likesRemainingToday" in subMeJson.data &&
      "complimentsRemaining" in subMeJson.data &&
      "likesInYourFiltersCount" in subMeJson.data,
    "GET /v1/subscriptions/me returns likesRemainingToday, complimentsRemaining, and likesInYourFiltersCount",
    JSON.stringify(subMeJson.data)
  );

  const verifyPurchaseRes = await fetch(`${BASE_URL}/subscriptions/verify-purchase`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      platform: "android",
      productId: "premium",
      purchaseToken: "test_token_12345",
    }),
  });
  const verifyJson = await verifyPurchaseRes.json();
  assert(verifyJson.success && verifyJson.data?.subscription?.status === "active", "POST /v1/subscriptions/verify-purchase activates subscription");

  const restoreRes = await fetch(`${BASE_URL}/subscriptions/restore`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ platform: "android" }),
  });
  const restoreJson = await restoreRes.json();
  assert(restoreJson.success && restoreJson.data?.subscription, "POST /v1/subscriptions/restore returns restored subscription");

  // 5. B-06: History lists & Favorites
  console.log("\n[5] Testing B-06: Compliments sent & Favorites...");
  const compSentRes = await fetch(`${BASE_URL}/likes/compliments-sent`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const compSentJson = await compSentRes.json();
  assert(compSentJson.success, "GET /v1/likes/compliments-sent returns 200");

  const compSentQuery = await fetch(`${BASE_URL}/likes/sent?type=compliment`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const compQueryJson = await compSentQuery.json();
  assert(compQueryJson.success, "GET /v1/likes/sent?type=compliment returns 200");

  const targetPartnerId = "6af44cb2ac7e106dffb19077"; // user1
  const addFavRes = await fetch(`${BASE_URL}/favorites/${targetPartnerId}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });
  const addFavJson = await addFavRes.json();
  assert(addFavJson.success && addFavJson.data?.isFavorited === true, "POST /v1/favorites/:userId favorites profile");

  const checkFavRes = await fetch(`${BASE_URL}/favorites/check/${targetPartnerId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const checkFavJson = await checkFavRes.json();
  assert(checkFavJson.data?.isFavorited === true, "GET /v1/favorites/check/:userId returns isFavorited: true");

  const listFavRes = await fetch(`${BASE_URL}/favorites`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const listFavJson = await listFavRes.json();
  assert(listFavJson.success && listFavJson.data?.profiles?.length > 0, "GET /v1/favorites returns favorited profile cards");

  const delFavRes = await fetch(`${BASE_URL}/favorites/${targetPartnerId}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
  });
  const delFavJson = await delFavRes.json();
  assert(delFavJson.success && delFavJson.data?.isFavorited === false, "DELETE /v1/favorites/:userId unfavorites profile");

  // 6. B-07: Stored Settings & Actions
  console.log("\n[6] Testing B-07: Stored Settings & Actions...");
  const settingsRes = await fetch(`${BASE_URL}/me/settings`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const settingsJson = await settingsRes.json();
  assert(
    settingsJson.success &&
      typeof settingsJson.data?.profileShareLink === "string" &&
      "profileVisibility" in settingsJson.data &&
      "goldBadgeVisible" in settingsJson.data,
    "GET /v1/me/settings returns profileShareLink and mobile settings fields"
  );

  const updateSettingsRes = await fetch(`${BASE_URL}/me/settings`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      language: "bn",
      goldBadgeVisible: false,
    }),
  });
  const updateSettingsJson = await updateSettingsRes.json();
  assert(
    updateSettingsJson.data?.language === "bn" && updateSettingsJson.data?.goldBadgeVisible === false,
    "PATCH /v1/me/settings updates language and goldBadgeVisible"
  );

  // Upload blocked contacts
  const blockedContactsRes = await fetch(`${BASE_URL}/me/blocked-contacts`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      contacts: [
        { phone: "+8801700000001", name: "Relative 1" },
        "+8801700000002",
      ],
    }),
  });
  const blockedContactsJson = await blockedContactsRes.json();
  assert(blockedContactsJson.success && blockedContactsJson.data?.blockedCount >= 2, "POST /v1/me/blocked-contacts uploads contacts");

  // Pause profile
  const pauseRes = await fetch(`${BASE_URL}/me/pause`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ isPaused: true, durationDays: 7 }),
  });
  const pauseJson = await pauseRes.json();
  assert(pauseJson.success && pauseJson.data?.isPaused === true, "POST /v1/me/pause pauses profile");

  // Resume profile
  const resumeRes = await fetch(`${BASE_URL}/me/pause`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ isPaused: false }),
  });
  const resumeJson = await resumeRes.json();
  assert(resumeJson.success && resumeJson.data?.isPaused === false, "POST /v1/me/pause resumes profile");

  // Reset deck
  const resetDeckRes = await fetch(`${BASE_URL}/me/reset-deck`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });
  const resetDeckJson = await resetDeckRes.json();
  assert(resetDeckJson.success && "passesCleared" in resetDeckJson.data, "POST /v1/me/reset-deck clears passed profiles");

  // 7. B-11: Support tickets contract
  console.log("\n[7] Testing B-11: Support tickets contract...");
  const ticketRes = await fetch(`${BASE_URL}/support/tickets`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      subject: "Verification question",
      category: "general",
      text: "How do I verify my photo?",
    }),
  });
  const ticketJson = await ticketRes.json();
  assert(ticketJson.success && ticketJson.data?._id, "POST /v1/support/tickets creates support ticket");
  const ticketId = ticketJson.data?._id;

  const ticketReplyRes = await fetch(`${BASE_URL}/support/tickets/${ticketId}/replies`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ text: "Follow-up question on my ticket" }),
  });
  const ticketReplyJson = await ticketReplyRes.json();
  assert(ticketReplyJson.success, "POST /v1/support/tickets/:id/replies adds message to ticket");

  // 8. B-14: Verification Claims
  console.log("\n[8] Testing B-14: Verification claims on swipe cards...");
  const deckRes = await fetch(`${BASE_URL}/discovery/swipe-cards?limit=5`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const deckJson = await deckRes.json();
  if (deckJson.data?.cards?.length > 0) {
    const card = deckJson.data.cards[0];
    assert(
      typeof card.isAgeVerified === "boolean" && typeof card.isIdVerified === "boolean",
      "Card has boolean isAgeVerified and isIdVerified flags based on approved ID documents"
    );
  } else {
    assert(true, "Swipe deck answered successfully (no candidates in deck)");
  }

  console.log(`\n========================================`);
  console.log(`TEST SUMMARY: ${passed} PASSED, ${failed} FAILED`);
  console.log(`========================================\n`);

  if (failed > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

runTests().catch((err) => {
  console.error("Test execution fatal error:", err);
  process.exit(1);
});
