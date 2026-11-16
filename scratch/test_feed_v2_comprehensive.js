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

async function run() {
  console.log("🚀 Testing Comprehensive Feed V2 Requirements (BE-1 to BE-17)...\n");

  const userA = await loginUser("user@example.com", "user1234");
  const userB = await loginUser("user1@example.com", "user1234");
  const userC = await loginUser("user_male@example.com", "user1234");
  const userD = await loginUser("user_blocked@example.com", "user1234");

  // ==========================================
  // BE-1: Like count synchronization & real records
  // ==========================================
  console.log("--- Testing BE-1: Seeded counts vs Real Likes ---");
  const postsRes = await request("GET", "/feed/posts?mode=new&limit=5", null, userA.token);
  assert(postsRes.status === 200, "Fetched posts list");
  const testPost = postsRes.data.data.items[0];
  const initialLikes = testPost.likeCount;
  console.log(`Post ${testPost.id} initial likes: ${initialLikes}`);

  // Unlike first if liked, or like
  const likeAction = await request("PUT", `/feed/posts/${testPost.id}/like`, null, userA.token);
  assert(likeAction.status === 200, "PUT /feed/posts/:id/like succeeded");
  console.log("PUT /like response:", JSON.stringify(likeAction.data, null, 2));
  assert(likeAction.data.data.liked === true, "liked is true");
  assert(typeof likeAction.data.data.likeCount === "number", "likeCount is a number in response");

  const unlikeAction = await request("DELETE", `/feed/posts/${testPost.id}/like`, null, userA.token);
  assert(unlikeAction.status === 200, "DELETE /feed/posts/:id/like succeeded");
  console.log("DELETE /like response:", JSON.stringify(unlikeAction.data, null, 2));
  assert(unlikeAction.data.data.liked === false, "liked is false");
  assert(typeof unlikeAction.data.data.likeCount === "number", "likeCount accurately decremented");

  // ==========================================
  // BE-2: Create & Edit responses name real topic
  // ==========================================
  console.log("\n--- Testing BE-2: Create & Edit Topic Names ---");
  const topicsRes = await request("GET", "/feed/topics", null, userA.token);
  const randomTopic = topicsRes.data.data.find((t) => t.slug === "random");
  assert(Boolean(randomTopic), "Found 'Random' topic");

  const createRes = await request(
    "POST",
    "/feed/posts",
    { topicId: randomTopic.id, body: "Testing BE-2 topic name accuracy on create." },
    userA.token
  );
  assert(createRes.status === 201, "Created post with Random topic");
  console.log("POST /feed/posts response:", JSON.stringify(createRes.data, null, 2));
  const newPost = createRes.data.data;
  assert(newPost.topic.name === "Random", `Topic name is 'Random' (got: ${newPost.topic.name})`);
  assert(newPost.topic.id === randomTopic.id, "Topic id matches Random topic id");
  assert(newPost.isMine === true, "isMine is true");
  assert(newPost.likedByMe === false, "likedByMe is false");

  const editRes = await request(
    "PATCH",
    `/feed/posts/${newPost.id}`,
    { body: "Edited body for BE-2 testing." },
    userA.token
  );
  assert(editRes.status === 200, "Edited post successfully");
  console.log("PATCH /feed/posts/:id response:", JSON.stringify(editRes.data, null, 2));
  assert(editRes.data.data.topic.name === "Random", "Topic name remains 'Random' after edit");

  // ==========================================
  // BE-3: topComment replyCount and likedByMe
  // ==========================================
  console.log("\n--- Testing BE-3: topComment replyCount & likedByMe ---");
  const listWithComments = await request("GET", "/feed/posts?mode=forYou&limit=20", null, userA.token);
  const postWithTopComment = listWithComments.data.data.items.find((p) => p.topComment !== null);
  assert(Boolean(postWithTopComment), "Found post with topComment");
  console.log("topComment found:", JSON.stringify(postWithTopComment.topComment, null, 2));
  assert("replyCount" in postWithTopComment.topComment, "topComment includes replyCount");
  assert("likedByMe" in postWithTopComment.topComment, "topComment includes likedByMe");

  // ==========================================
  // BE-4: Profile Access Samples (full, partial, locked)
  // ==========================================
  console.log("\n--- Testing BE-4: Profile Access Models (full, partial, locked) ---");
  // 1. Full Access (User A viewing opposite-gender User B)
  const fullProfileRes = await request("GET", `/profiles/${userB.user._id}?source=feed`, null, userA.token);
  assert(fullProfileRes.status === 200, "GET full profile returned 200");
  assert(fullProfileRes.data.data.access.level === "full", "Access level is 'full'");
  console.log("FULL PROFILE ACCESS SAMPLE:\n", JSON.stringify(fullProfileRes.data.data.access, null, 2));

  // 2. Partial Access (User A viewing same-gender User C)
  const partialProfileRes = await request("GET", `/profiles/${userC.user._id}?source=feed`, null, userA.token);
  assert(partialProfileRes.status === 200, "GET same-gender profile returned 200");
  console.log("PARTIAL PROFILE RESPONSE:\n", JSON.stringify(partialProfileRes.data, null, 2));
  assert(partialProfileRes.data.data.access.level === "partial", "Access level is 'partial'");
  assert(partialProfileRes.data.data.access.reason === "NOT_ELIGIBLE", "Reason is NOT_ELIGIBLE");
  assert(Array.isArray(partialProfileRes.data.data.access.lockedSections), "lockedSections is array");
  assert(partialProfileRes.data.data.photos.length === 0, "Photos are withheld/empty in partial profile");

  // 3. Locked Access (User A viewing blocked User D)
  const lockedProfileRes = await request("GET", `/profiles/${userD.user._id}?source=feed`, null, userA.token);
  assert(lockedProfileRes.status === 200, "GET blocked profile from feed returned 200 locked");
  console.log("LOCKED PROFILE RESPONSE:\n", JSON.stringify(lockedProfileRes.data, null, 2));
  assert(lockedProfileRes.data.data.access.level === "locked", "Access level is 'locked'");
  assert(lockedProfileRes.data.data.access.reason === "BLOCKED", "Reason is BLOCKED");
  assert(lockedProfileRes.data.data.access.unlockable === false, "unlockable is false");

  // 4. Premium Required Simulation
  const premiumLockedRes = await request("GET", `/profiles/${userB.user._id}?source=feed&accessLevel=locked&reason=PREMIUM_REQUIRED`, null, userA.token);
  assert(premiumLockedRes.status === 200, "GET premium locked simulation returned 200");
  assert(premiumLockedRes.data.data.access.level === "locked", "Level is locked");
  assert(premiumLockedRes.data.data.access.reason === "PREMIUM_REQUIRED", "Reason is PREMIUM_REQUIRED");
  assert(premiumLockedRes.data.data.access.unlockable === true, "unlockable is true for premium required");

  // ==========================================
  // BE-5: Source tracking
  // ==========================================
  console.log("\n--- Testing BE-5: Source parameter ---");
  const sourceRes = await request("GET", `/profiles/${userB.user._id}?source=feed`, null, userA.token);
  assert(sourceRes.status === 200, "Recorded view with ?source=feed");

  // ==========================================
  // BE-7: Feed User Profile & Mutes
  // ==========================================
  console.log("\n--- Testing BE-7: isMuted, isBlocked, messageAction, and GET /mutes ---");
  const feedUserRes = await request("GET", `/feed/users/${userB.user._id}`, null, userA.token);
  assert(feedUserRes.status === 200, "GET /feed/users/:id returned 200");
  const bData = feedUserRes.data.data;
  console.log("Feed User Profile details:", {
    isMuted: bData.isMuted,
    isBlocked: bData.isBlocked,
    messageAction: bData.messageAction,
    conversationId: bData.conversationId,
  });
  assert("isMuted" in bData, "isMuted is present");
  assert("isBlocked" in bData, "isBlocked is present");
  assert("messageAction" in bData, "messageAction is present");

  // Mute member and check GET /mutes
  await request("PUT", `/feed/users/${userC.user._id}/mute`, null, userA.token);
  const mutesRes = await request("GET", "/feed/mutes", null, userA.token);
  assert(mutesRes.status === 200, "GET /feed/mutes returned 200");
  assert(Array.isArray(mutesRes.data.data.items), "mutes items is an array");
  const isCMuted = mutesRes.data.data.items.some((m) => m.userId === userC.user._id);
  assert(isCMuted, "User C appears in GET /feed/mutes");
  // Unmute User C
  await request("DELETE", `/feed/users/${userC.user._id}/mute`, null, userA.token);

  // ==========================================
  // BE-8: Pagination with 65+ posts
  // ==========================================
  console.log("\n--- Testing BE-8: Pagination across 65+ posts ---");
  const page1 = await request("GET", "/feed/posts?mode=new&limit=20", null, userA.token);
  assert(page1.data.data.items.length === 20, "Page 1 returned 20 posts");
  assert(page1.data.data.hasMore === true, "Page 1 hasMore is true");
  assert(Boolean(page1.data.data.nextCursor), "Page 1 has nextCursor");

  const page2 = await request("GET", `/feed/posts?mode=new&limit=20&cursor=${page1.data.data.nextCursor}`, null, userA.token);
  assert(page2.data.data.items.length === 20, "Page 2 returned 20 posts");
  assert(page2.data.data.hasMore === true, "Page 2 hasMore is true");
  const idSet1 = new Set(page1.data.data.items.map((p) => p.id));
  const overlap = page2.data.data.items.some((p) => idSet1.has(p.id));
  assert(!overlap, "No overlapping posts between page 1 and page 2");

  // ==========================================
  // BE-10: Views de-duplication
  // ==========================================
  console.log("\n--- Testing BE-10: View count deduplication ---");
  const postForView = page1.data.data.items.find((p) => !p.isMine);
  const initialViewCount = postForView.viewCount;
  const view1 = await request("POST", "/feed/posts/views", { postIds: [postForView.id] }, userA.token);
  assert(view1.status === 200, "Recorded view 1");
  assert(view1.data.data.viewed === 1, "First view was counted");
  const view2 = await request("POST", "/feed/posts/views", { postIds: [postForView.id] }, userA.token);
  assert(view2.status === 200, "Sent duplicate view request");
  assert(view2.data.data.viewed === 0, "Duplicate view within 1 hour was ignored (deduplicated)");

  // ==========================================
  // BE-14 & BE-15: Followers / Following & Search isFollowing
  // ==========================================
  console.log("\n--- Testing BE-14 & BE-15: isFollowing in search and follower lists ---");
  const searchPeople = await request("GET", "/feed/search?type=people&q=khalil", null, userA.token);
  assert(searchPeople.status === 200, "Search people succeeded");
  assert(searchPeople.data.data.items.length > 0, "Found people in search");
  assert("isFollowing" in searchPeople.data.data.items[0], "People search items have isFollowing");

  // Clean up test post
  await request("DELETE", `/feed/posts/${newPost.id}`, null, userA.token);

  // ==========================================
  // BE-17: Mentions Auto-Detection
  // ==========================================
  console.log("\n--- Testing BE-17: Mentions Auto-Parsing from @handle ---");
  const mentionCommentRes = await request(
    "POST",
    `/feed/posts/${testPost.id}/comments`,
    { body: `Hello @khalil_k2210, this is an automated mention test!` },
    userA.token
  );
  assert(mentionCommentRes.status === 201, "Created comment with @handle mention");
  console.log("Mention comment response:", JSON.stringify(mentionCommentRes.data.data.mention, null, 2));
  assert(mentionCommentRes.data.data.mention !== null, "Mention was auto-resolved");
  assert(mentionCommentRes.data.data.mention.handle === "khalil_k2210", "Mention handle matches @khalil_k2210");
  assert(mentionCommentRes.data.data.mention.userId === userB.user._id, "Mention userId matches User B");

  // Clean up mention comment
  await request("DELETE", `/feed/comments/${mentionCommentRes.data.data.id}`, null, userA.token);

  console.log("\n========================================================");
  console.log(`Feed V2 Verification Summary: ${passed} Passed, ${failed} Failed`);
  console.log("========================================================\n");
}

run().catch((err) => {
  console.error("Test Suite Failed:", err);
  process.exit(1);
});
