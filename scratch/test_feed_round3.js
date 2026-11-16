import dotenv from "dotenv";
dotenv.config();

const BASE_URL = process.env.BASE_URL || "http://localhost:5001/api/v1";

let passed = 0;
let failed = 0;

function assert(condition, message) {
  if (condition) {
    console.log(`✅ [PASS] ${message}`);
    passed++;
  } else {
    console.error(`❌ [FAIL] ${message}`);
    failed++;
    throw new Error(`Assertion failed: ${message}`);
  }
}

async function request(method, path, body = null, token = null) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers["Authorization"] = `Bearer ${token}`;

  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });

  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch (_) {
    json = { raw: text };
  }
  return { status: res.status, ok: res.ok, data: json };
}

async function loginUser(email, password) {
  const res = await request("POST", "/auth/login", { email, password });
  if (!res.ok) throw new Error(`Login failed for ${email}`);
  return { token: res.data.data.accessToken, user: res.data.data.user };
}

async function runRound3Tests() {
  console.log("🚀 Running Verification Suite for Feed Round 3 (BE-18 to BE-23)...\n");

  const userA = await loginUser("user@example.com", "user1234");
  const userB = await loginUser("user1@example.com", "user1234");
  const userC = await loginUser("user_male@example.com", "user1234");
  const userD = await loginUser("user_blocked@example.com", "user1234");

  console.log("Authenticated test users:");
  console.log(` - User A: ${userA.user._id} (${userA.user.fullName})`);
  console.log(` - User B: ${userB.user._id} (${userB.user.fullName})`);
  console.log(` - User C: ${userC.user._id} (${userC.user.fullName})`);
  console.log(` - User D: ${userD.user._id} (${userD.user.fullName})`);

  // ==========================================
  // BE-18: Ineligible compliments and duplicate protection
  // ==========================================
  console.log("\n--- Testing BE-18: Ineligible Compliments & Duplicates ---");

  // 1. Same-gender compliment rejection
  const sameGenderCompliment = await request(
    "POST",
    "/profiles/swipe",
    { action: "complement", targetUserId: userC.user._id, text: "Test compliment to same-gender" },
    userA.token
  );
  console.log("Same-gender compliment rejection response:\n", JSON.stringify(sameGenderCompliment.data, null, 2));
  assert(sameGenderCompliment.status === 400, "Same-gender compliment rejected with 400");
  assert(sameGenderCompliment.data.code === "NOT_ELIGIBLE", "Code is NOT_ELIGIBLE");

  // 2. Same-gender like rejection
  const sameGenderLike = await request(
    "POST",
    "/profiles/swipe",
    { action: "like", targetUserId: userC.user._id },
    userA.token
  );
  assert(sameGenderLike.status === 400, "Same-gender like rejected with 400");
  assert(sameGenderLike.data.code === "NOT_ELIGIBLE", "Like code is NOT_ELIGIBLE");

  // 3. GET /feed/users/:id on same gender must return messageAction: "none"
  const feedProfileC = await request("GET", `/feed/users/${userC.user._id}`, null, userA.token);
  assert(feedProfileC.status === 200, "GET feed profile for User C returned 200");
  console.log("Tariq (User C) messageAction & complimentSent:", {
    messageAction: feedProfileC.data.data.messageAction,
    complimentSent: feedProfileC.data.data.complimentSent,
  });
  assert(feedProfileC.data.data.messageAction === "none", "User C messageAction is 'none'");
  assert(feedProfileC.data.data.complimentSent === false, "User C complimentSent is false");

  // 4. Duplicate like/compliment rejection
  // Ensure A has a like record on B
  await request("POST", "/profiles/swipe", { action: "like", targetUserId: userB.user._id }, userA.token);
  // Attempt second swipe (compliment) to B
  const duplicateCompliment = await request(
    "POST",
    "/profiles/swipe",
    { action: "complement", targetUserId: userB.user._id, text: "Second attempt duplicate" },
    userA.token
  );
  console.log("Duplicate compliment rejection response:\n", JSON.stringify(duplicateCompliment.data, null, 2));
  assert(duplicateCompliment.status === 409, "Duplicate compliment returns 409 Conflict");
  assert(duplicateCompliment.data.code === "ALREADY_LIKED", "Code is ALREADY_LIKED");

  // 5. Check complimentSent on User B
  const feedProfileB = await request("GET", `/feed/users/${userB.user._id}`, null, userA.token);
  assert(feedProfileB.status === 200, "GET feed profile for User B returned 200");
  assert(feedProfileB.data.data.complimentSent === true, "User B complimentSent is true after like/compliment");

  // ==========================================
  // BE-19: Blocked member profile consistency (Rule b)
  // ==========================================
  console.log("\n--- Testing BE-19: Blocked Member Consistency (Rule b) ---");

  // 1. Caller blocked target (User A blocked User D)
  const feedProfileD = await request("GET", `/feed/users/${userD.user._id}`, null, userA.token);
  console.log("Feed profile blocked response:\n", JSON.stringify(feedProfileD.data, null, 2));
  assert(feedProfileD.status === 403, "GET /feed/users/:blockedId returns 403");
  assert(feedProfileD.data.code === "BLOCKED", "Code is BLOCKED");

  const marriageProfileD = await request("GET", `/profiles/${userD.user._id}`, null, userA.token);
  console.log("Marriage profile blocked response:\n", JSON.stringify(marriageProfileD.data, null, 2));
  assert(marriageProfileD.status === 403, "GET /profiles/:blockedId returns 403");
  assert(marriageProfileD.data.code === "BLOCKED", "Code is BLOCKED");

  // 2. allowLocked=true allows inspecting locked design preview
  const allowLockedRes = await request("GET", `/profiles/${userD.user._id}?allowLocked=true`, null, userA.token);
  assert(allowLockedRes.status === 200, "GET /profiles/:id?allowLocked=true returns 200");
  assert(allowLockedRes.data.data.access.level === "locked", "Level is locked with allowLocked=true");

  // ==========================================
  // BE-20: Report reasons per targetType
  // ==========================================
  console.log("\n--- Testing BE-20: Report Reasons per Target Type ---");

  // 1. GET /reports/reasons?targetType=post
  const postReasonsRes = await request("GET", "/reports/reasons?targetType=post", null, userA.token);
  assert(postReasonsRes.status === 200, "GET /reports/reasons?targetType=post returned 200");
  console.log("Post report reasons:", JSON.stringify(postReasonsRes.data.data.reasons, null, 2));
  assert(postReasonsRes.data.data.reasons.some((r) => r.value === "inappropriate_content"), "Includes inappropriate_content");
  assert(!postReasonsRes.data.data.reasons.some((r) => r.value === "fake_profile"), "Does NOT include fake_profile for posts");

  // 2. GET /reports/reasons?targetType=feedUser
  const userReasonsRes = await request("GET", "/reports/reasons?targetType=feedUser", null, userA.token);
  assert(userReasonsRes.status === 200, "GET /reports/reasons?targetType=feedUser returned 200");
  assert(userReasonsRes.data.data.reasons.some((r) => r.value === "fake_profile"), "Includes fake_profile for feedUser");

  // 3. Inappropriate reason for post is rejected
  const postsList = await request("GET", "/feed/posts?limit=1", null, userA.token);
  const samplePostId = postsList.data.data.items[0].id;
  const invalidReasonReport = await request(
    "POST",
    "/reports",
    { targetType: "post", postId: samplePostId, reason: "fake_profile" },
    userA.token
  );
  console.log("Invalid reason report response:\n", JSON.stringify(invalidReasonReport.data, null, 2));
  assert(invalidReasonReport.status === 400, "Mismatched report reason rejected with 400");
  assert(invalidReasonReport.data.code === "INVALID_REPORT_REASON", "Code is INVALID_REPORT_REASON");

  // 4. Description length > 1000 characters is rejected
  const longDesc = "a".repeat(1005);
  const longDescReport = await request(
    "POST",
    "/reports",
    { targetType: "post", postId: samplePostId, reason: "spam", description: longDesc },
    userA.token
  );
  assert(longDescReport.status === 400, "Description > 1000 chars rejected with 400");
  assert(longDescReport.data.code === "DESCRIPTION_TOO_LONG", "Code is DESCRIPTION_TOO_LONG");

  // ==========================================
  // BE-22: Distinct Display Names
  // ==========================================
  console.log("\n--- Testing BE-22: Distinct Display Names ---");
  const authorARes = await request("GET", "/me/feed-author", null, userA.token);
  assert(authorARes.data.data.displayName === "Ayat N.", `User A displayName is 'Ayat N.' (got: ${authorARes.data.data.displayName})`);

  const authorBRes = await request("GET", `/feed/users/${userB.user._id}`, null, userA.token);
  assert(authorBRes.data.data.displayName === "Khalil K.", `User B displayName is 'Khalil K.' (got: ${authorBRes.data.data.displayName})`);

  const authorCRes = await request("GET", `/feed/users/${userC.user._id}`, null, userA.token);
  assert(authorCRes.data.data.displayName === "Tariq M.", `User C displayName is 'Tariq M.' (got: ${authorCRes.data.data.displayName})`);

  // ==========================================
  // BE-23: Likes Count
  // ==========================================
  console.log("\n--- Testing BE-23: Likes Count ---");
  assert(typeof authorCRes.data.data.likesCount === "number", "likesCount is a valid number representing total likes received");
  console.log(`Tariq's likesCount (likes received across all published posts): ${authorCRes.data.data.likesCount}`);

  console.log("\n========================================================");
  console.log(`Feed Round 3 Summary: ${passed} Passed, ${failed} Failed`);
  console.log("========================================================\n");
}

runRound3Tests().catch((err) => {
  console.error("Test Suite Error:", err);
  process.exit(1);
});

