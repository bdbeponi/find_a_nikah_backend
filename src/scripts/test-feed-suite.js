/**
 * Comprehensive Verification Suite for Feed Tab (Phases 0 - 5)
 */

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

async function runFeedVerification() {
  console.log("🚀 Starting Community Feed Verification Suite...\n");

  const userA = await loginUser("user@example.com", "user1234");
  const userB = await loginUser("user1@example.com", "user1234");

  // Ensure unblocked between A and B
  await request("DELETE", `/blocks/${userB.user._id}`, null, userA.token);
  await request("DELETE", `/blocks/${userA.user._id}`, null, userB.token);

  // ==========================================
  // PHASE 0: Identity + Topics (§3, §4)
  // ==========================================
  console.log("--- PHASE 0: Identity + Topics (§3, §4) ---");

  // 1. My Feed identity
  const meFeedRes = await request("GET", "/me/feed-author", null, userA.token);
  assert(meFeedRes.status === 200, "GET /me/feed-author returned 200");
  const authorA = meFeedRes.data.data;
  assert(authorA.userId === userA.user._id, "Author userId matches caller");
  assert("displayName" in authorA, "Author has displayName");
  assert(authorA.displayName === "Ayat N.", "DisplayName is formatted first name + last initial");
  assert("handle" in authorA && authorA.handle.length > 0, "Author has auto-generated handle");
  assert("countryCode" in authorA, "Author has countryCode");
  assert("isVerified" in authorA, "Author has isVerified boolean");
  assert(authorA.isMe === true, "Author isMe is true for caller");

  // 2. Feed Topics
  const topicsRes = await request("GET", "/feed/topics", null, userA.token);
  assert(topicsRes.status === 200, "GET /feed/topics returned 200");
  const topics = topicsRes.data.data;
  assert(Array.isArray(topics) && topics.length >= 4, "Returned at least 4 feed topics");
  const marriageTopic = topics.find((t) => t.slug === "all-things-marriage");
  assert(Boolean(marriageTopic), "Topic 'All things marriage' exists");
  assert(marriageTopic.canPost === true, "Regular topic canPost is true");
  const announceTopic = topics.find((t) => t.slug === "announcements");
  if (announceTopic) {
    assert(announceTopic.canPost === false, "Announcements topic canPost is false");
  }

  // ==========================================
  // PHASE 1: Read-Only Feed (§5, §6, §7)
  // ==========================================
  console.log("\n--- PHASE 1: Read-Only Feed (§5, §6, §7) ---");

  // 3. Posts list (For You)
  const postsRes = await request("GET", "/feed/posts?mode=forYou&limit=10", null, userA.token);
  assert(postsRes.status === 200, "GET /feed/posts?mode=forYou returned 200");
  assert("items" in postsRes.data.data, "Response has items array");
  assert("hasMore" in postsRes.data.data, "Response has hasMore boolean");
  const items = postsRes.data.data.items;
  assert(items.length > 0, "Feed returned active posts");

  const postObj = items[0];
  assert("id" in postObj, "Post has id");
  assert("author" in postObj, "Post has author object");
  assert("topic" in postObj && "name" in postObj.topic, "Post has topic object with name");
  assert("body" in postObj, "Post has body");
  assert("likeCount" in postObj, "Post has likeCount");
  assert("commentCount" in postObj, "Post has commentCount");
  assert("viewCount" in postObj, "Post has viewCount");
  assert("likedByMe" in postObj, "Post has likedByMe");
  assert("isMine" in postObj, "Post has isMine");

  // 4. Posts list (Newest mode & Topic filter)
  const newPostsRes = await request(
    "GET",
    `/feed/posts?mode=new&topicId=${marriageTopic.id}&limit=5`,
    null,
    userA.token
  );
  assert(newPostsRes.status === 200, "GET /feed/posts?mode=new&topicId=... returned 200");

  // 5. One post by ID (§6)
  const onePostRes = await request("GET", `/feed/posts/${postObj.id}`, null, userA.token);
  assert(onePostRes.status === 200, "GET /feed/posts/:postId returned 200");
  assert(onePostRes.data.data.id === postObj.id, "Retrieved post ID matches");

  // Non-existent post ID returns 404 POST_NOT_FOUND
  const notFoundRes = await request("GET", "/feed/posts/6af000000000000000000000", null, userA.token);
  assert(notFoundRes.status === 404, "Non-existent post returns 404");
  assert(notFoundRes.data.code === "POST_NOT_FOUND", "Error code is POST_NOT_FOUND");

  // 6. Comments list on post (§7)
  const commentsRes = await request("GET", `/feed/posts/${postObj.id}/comments?sort=popular`, null, userA.token);
  assert(commentsRes.status === 200, "GET /feed/posts/:postId/comments returned 200");
  assert(Array.isArray(commentsRes.data.data.items), "Comments items is an array");

  // ==========================================
  // PHASE 2: Create, Like, Edit, Delete Posts (§8, §9, §10, §11)
  // ==========================================
  console.log("\n--- PHASE 2: Create, Like, Edit, Delete Posts (§8, §9, §10, §11) ---");

  // 7. Create Post
  const createPostRes = await request(
    "POST",
    "/feed/posts",
    { topicId: marriageTopic.id, body: "Temporary test post for Phase 2 automation." },
    userA.token
  );
  assert(createPostRes.status === 201, "POST /feed/posts created post (201)");
  const createdPost = createPostRes.data.data;
  assert(createdPost.body === "Temporary test post for Phase 2 automation.", "Body matches created text");
  assert(createdPost.isMine === true, "Created post isMine is true for author");

  // 8. Like & Unlike Post (Idempotent) (§9)
  const likeRes = await request("PUT", `/feed/posts/${createdPost.id}/like`, null, userB.token);
  assert(likeRes.status === 200, "PUT /feed/posts/:postId/like returned 200");
  assert(likeRes.data.data.liked === true, "liked is true");

  const unlikeRes = await request("DELETE", `/feed/posts/${createdPost.id}/like`, null, userB.token);
  assert(unlikeRes.status === 200, "DELETE /feed/posts/:postId/like returned 200");
  assert(unlikeRes.data.data.liked === false, "liked is false");

  // 9. Edit Post (§10)
  const editPostRes = await request(
    "PATCH",
    `/feed/posts/${createdPost.id}`,
    { body: "Updated test post content." },
    userA.token
  );
  assert(editPostRes.status === 200, "PATCH /feed/posts/:postId returned 200");
  assert(editPostRes.data.data.body === "Updated test post content.", "Body was successfully updated");
  assert(editPostRes.data.data.editedAt !== null, "editedAt timestamp was set");

  // 10. Record Views (§11)
  const viewsRes = await request("POST", "/feed/posts/views", { postIds: [createdPost.id] }, userA.token);
  assert(viewsRes.status === 200, "POST /feed/posts/views returned 200");
  assert(viewsRes.data.data.viewed === 1, "viewed count is 1");

  // 11. Delete Post (§10)
  const deletePostRes = await request("DELETE", `/feed/posts/${createdPost.id}`, null, userA.token);
  assert(deletePostRes.status === 204, "DELETE /feed/posts/:postId returned 204 No Content");

  // Fetching deleted post returns 410 POST_DELETED
  const getDeletedRes = await request("GET", `/feed/posts/${createdPost.id}`, null, userA.token);
  assert(getDeletedRes.status === 410, "Fetching deleted post returns 410");
  assert(getDeletedRes.data.code === "POST_DELETED", "Error code is POST_DELETED");

  // ==========================================
  // PHASE 3: Comments and Replies (§12)
  // ==========================================
  console.log("\n--- PHASE 3: Comments and Replies (§12) ---");

  // Use postObj from Phase 1
  const createCommentRes = await request(
    "POST",
    `/feed/posts/${postObj.id}/comments`,
    { body: "Test comment on existing post." },
    userA.token
  );
  assert(createCommentRes.status === 201, "POST /feed/posts/:postId/comments returned 201");
  const newComment = createCommentRes.data.data;
  assert(newComment.body === "Test comment on existing post.", "Comment body matches");

  // Create reply to comment
  const replyRes = await request(
    "POST",
    `/feed/posts/${postObj.id}/comments`,
    { body: "Test reply to comment.", parentId: newComment.id, mentionUserId: userA.user._id },
    userB.token
  );
  assert(replyRes.status === 201, "Reply created with parentId (201)");
  const replyComment = replyRes.data.data;
  assert(replyComment.parentId === newComment.id, "Reply parentId matches parent comment");

  // Like comment
  const likeCommentRes = await request("PUT", `/feed/comments/${newComment.id}/like`, null, userB.token);
  assert(likeCommentRes.status === 200, "PUT /feed/comments/:commentId/like returned 200");
  assert(likeCommentRes.data.data.liked === true, "Comment liked is true");

  // Delete comment
  const delCommentRes = await request("DELETE", `/feed/comments/${newComment.id}`, null, userA.token);
  assert(delCommentRes.status === 204, "DELETE /feed/comments/:commentId returned 204");

  // ==========================================
  // PHASE 4: Feed Profile, Follow, Search (§13, §14, §15, §16)
  // ==========================================
  console.log("\n--- PHASE 4: Feed Profile, Follow, Search (§13, §14, §15, §16) ---");

  // 12. Feed user profile (§14)
  const userProfileRes = await request("GET", `/feed/users/${userB.user._id}`, null, userA.token);
  assert(userProfileRes.status === 200, "GET /feed/users/:userId returned 200");
  const bFeedProfile = userProfileRes.data.data;
  assert("followersCount" in bFeedProfile, "Profile has followersCount");
  assert("postsCount" in bFeedProfile, "Profile has postsCount");
  assert("isFollowing" in bFeedProfile, "Profile has isFollowing");

  // 13. Follow / Unfollow (§15)
  const followRes = await request("PUT", `/feed/users/${userB.user._id}/follow`, null, userA.token);
  assert(followRes.status === 200, "PUT /feed/users/:userId/follow returned 200");
  assert(followRes.data.data.following === true, "following is true");

  const unfollowRes = await request("DELETE", `/feed/users/${userB.user._id}/follow`, null, userA.token);
  assert(unfollowRes.status === 200, "DELETE /feed/users/:userId/follow returned 200");
  assert(unfollowRes.data.data.following === false, "following is false");

  // 14. Feed Search (§16)
  const searchPostsRes = await request("GET", "/feed/search?q=advice&type=posts", null, userA.token);
  assert(searchPostsRes.status === 200, "GET /feed/search?type=posts returned 200");
  assert(Array.isArray(searchPostsRes.data.data.items), "Search posts items is an array");

  const searchPeopleRes = await request("GET", "/feed/search?q=khalil&type=people", null, userA.token);
  assert(searchPeopleRes.status === 200, "GET /feed/search?type=people returned 200");
  assert(Array.isArray(searchPeopleRes.data.data.items), "Search people items is an array");

  // 15. Marriage Profile Access Model (§13)
  const marriageProfileRes = await request("GET", `/profiles/${userB.user._id}`, null, userA.token);
  assert(marriageProfileRes.status === 200, "GET /profiles/:userId returned 200");
  assert("access" in marriageProfileRes.data.data, "Marriage profile has access object");
  assert("level" in marriageProfileRes.data.data.access, "Access object has level");

  // ==========================================
  // PHASE 5: Safety, Mute, Reports (§17)
  // ==========================================
  console.log("\n--- PHASE 5: Safety, Mute, Reports (§17) ---");

  // 16. Mute & Unmute posts from member
  const muteRes = await request("PUT", `/feed/users/${userB.user._id}/mute`, null, userA.token);
  assert(muteRes.status === 200, "PUT /feed/users/:userId/mute returned 200");
  assert(muteRes.data.data.muted === true, "muted is true");

  const unmuteRes = await request("DELETE", `/feed/users/${userB.user._id}/mute`, null, userA.token);
  assert(unmuteRes.status === 200, "DELETE /feed/users/:userId/mute returned 200");
  assert(unmuteRes.data.data.muted === false, "muted is false");

  // 17. Report post
  const reportRes = await request(
    "POST",
    "/reports",
    { targetType: "post", postId: postObj.id, reason: "inappropriate_content", description: "Test report on post" },
    userA.token
  );
  assert(reportRes.status === 201 || reportRes.status === 409, "POST /reports on post returned 201 or 409 duplicate");

  // ==========================================
  // ROUND 2 VERIFICATIONS (BE-1 to BE-17)
  // ==========================================
  console.log("\n--- ROUND 2 VERIFICATIONS (BE-1 to BE-17) ---");
  const userC = await loginUser("user_male@example.com", "user1234");
  const userD = await loginUser("user_blocked@example.com", "user1234");

  // BE-1: Like count synchronization & real records
  console.log("-> Checking BE-1: Like count exact synchronization");
  const b1Post = items[0];
  const b1Like = await request("PUT", `/feed/posts/${b1Post.id}/like`, null, userA.token);
  assert(b1Like.status === 200, "BE-1: PUT /like returned 200");
  assert(typeof b1Like.data.data.likeCount === "number", "BE-1: likeCount present in like toggle");
  const b1Unlike = await request("DELETE", `/feed/posts/${b1Post.id}/like`, null, userA.token);
  assert(b1Unlike.status === 200, "BE-1: DELETE /like returned 200");
  assert(b1Unlike.data.data.liked === false, "BE-1: liked is false");

  // BE-2: Create & edit topic name
  console.log("-> Checking BE-2: Create & edit topic naming");
  const randomTopic = topics.find((t) => t.slug === "random") || topics[1];
  const b2Create = await request(
    "POST",
    "/feed/posts",
    { topicId: randomTopic.id, body: "Post created for BE-2 test." },
    userA.token
  );
  assert(b2Create.status === 201, "BE-2: Post created");
  assert(b2Create.data.data.topic.name === randomTopic.name, "BE-2: Created topic name matches");
  assert(b2Create.data.data.topic.name !== "General", "BE-2: Topic name is NOT 'General'");
  const b2Edit = await request(
    "PATCH",
    `/feed/posts/${b2Create.data.data.id}`,
    { body: "Post edited for BE-2 test." },
    userA.token
  );
  assert(b2Edit.status === 200, "BE-2: Post edited");
  assert(b2Edit.data.data.topic.name === randomTopic.name, "BE-2: Edited topic name matches");
  await request("DELETE", `/feed/posts/${b2Create.data.data.id}`, null, userA.token);

  // BE-3: topComment replyCount and likedByMe
  console.log("-> Checking BE-3: topComment replyCount and likedByMe");
  const feedWithComments = await request("GET", "/feed/posts?mode=forYou&limit=25", null, userA.token);
  const foundTopC = feedWithComments.data.data.items.find((p) => p.topComment !== null);
  if (foundTopC) {
    assert("replyCount" in foundTopC.topComment, "BE-3: topComment has replyCount");
    assert("likedByMe" in foundTopC.topComment, "BE-3: topComment has likedByMe");
  }

  // BE-4: Profile access samples (full, partial, locked)
  console.log("-> Checking BE-4: Profile access models");
  const fullAccess = await request("GET", `/profiles/${userB.user._id}?source=feed`, null, userA.token);
  assert(fullAccess.data.data.access.level === "full", "BE-4: Opposite gender access is 'full'");

  const partialAccess = await request("GET", `/profiles/${userC.user._id}?source=feed`, null, userA.token);
  assert(partialAccess.data.data.access.level === "partial", "BE-4: Same gender access is 'partial'");
  assert(partialAccess.data.data.access.reason === "NOT_ELIGIBLE", "BE-4: Partial reason is NOT_ELIGIBLE");
  assert(partialAccess.data.data.photos.length === 0, "BE-4: Photos withheld in partial profile");

  // BE-4 & BE-19: Blocked profile handling (Rule b)
  const lockedAccess = await request("GET", `/profiles/${userD.user._id}?allowLocked=true`, null, userA.token);
  assert(lockedAccess.data.data.access.level === "locked", "BE-4: Blocked access is 'locked' with allowLocked");
  assert(lockedAccess.data.data.access.reason === "BLOCKED", "BE-4: Locked reason is BLOCKED");
  assert(lockedAccess.data.data.access.unlockable === false, "BE-4: Blocked is not unlockable");

  const blockedFeedProfile = await request("GET", `/feed/users/${userD.user._id}`, null, userA.token);
  assert(blockedFeedProfile.status === 403, "BE-19: Blocked feed profile returns 403");
  assert(blockedFeedProfile.data.code === "BLOCKED", "BE-19: Error code is BLOCKED");

  const blockedMarriageProfile = await request("GET", `/profiles/${userD.user._id}`, null, userA.token);
  assert(blockedMarriageProfile.status === 403, "BE-19: Blocked marriage profile returns 403");
  assert(blockedMarriageProfile.data.code === "BLOCKED", "BE-19: Error code is BLOCKED");

  const premiumSim = await request("GET", `/profiles/${userB.user._id}?source=feed&accessLevel=locked&reason=PREMIUM_REQUIRED`, null, userA.token);
  assert(premiumSim.data.data.access.level === "locked", "BE-4: Premium locked simulation returns 'locked'");
  assert(premiumSim.data.data.access.reason === "PREMIUM_REQUIRED", "BE-4: Reason is PREMIUM_REQUIRED");

  // BE-5: Source tracking
  console.log("-> Checking BE-5: Source tracking query parameter");
  const sourceCheck = await request("GET", `/profiles/${userB.user._id}?source=feed`, null, userA.token);
  assert(sourceCheck.status === 200, "BE-5: Profile view with source=feed recorded");

  // BE-7: Feed User Profile & Mutes list
  console.log("-> Checking BE-7: isMuted, isBlocked, messageAction, and GET /mutes");
  const feedUser = await request("GET", `/feed/users/${userB.user._id}`, null, userA.token);
  assert("isMuted" in feedUser.data.data, "BE-7: isMuted is present");
  assert("isBlocked" in feedUser.data.data, "BE-7: isBlocked is present");
  assert("messageAction" in feedUser.data.data, "BE-7: messageAction is present");
  await request("PUT", `/feed/users/${userC.user._id}/mute`, null, userA.token);
  const mutesList = await request("GET", "/feed/mutes", null, userA.token);
  assert(mutesList.status === 200, "BE-7: GET /feed/mutes returned 200");
  assert(mutesList.data.data.items.some((m) => m.userId === userC.user._id), "BE-7: User C is in mutes list");
  await request("DELETE", `/feed/users/${userC.user._id}/mute`, null, userA.token);

  // BE-8: Pagination stability
  console.log("-> Checking BE-8: Pagination across 60+ seeded posts");
  const page1 = await request("GET", "/feed/posts?mode=new&limit=20", null, userA.token);
  assert(page1.data.data.items.length === 20, "BE-8: Page 1 returned 20 items");
  assert(page1.data.data.hasMore === true, "BE-8: Page 1 hasMore is true");
  const page2 = await request("GET", `/feed/posts?mode=new&limit=20&cursor=${page1.data.data.nextCursor}`, null, userA.token);
  assert(page2.data.data.items.length === 20, "BE-8: Page 2 returned 20 items");
  const p1Ids = new Set(page1.data.data.items.map((i) => i.id));
  assert(!page2.data.data.items.some((i) => p1Ids.has(i.id)), "BE-8: No duplicate posts across pages");

  // BE-10: Views deduplication
  console.log("-> Checking BE-10: View count deduplication");
  const samplePost = page1.data.data.items.find((p) => !p.isMine);
  const v1 = await request("POST", "/feed/posts/views", { postIds: [samplePost.id] }, userA.token);
  assert(v1.status === 200, "BE-10: View 1 recorded");
  const v2 = await request("POST", "/feed/posts/views", { postIds: [samplePost.id] }, userA.token);
  assert(v2.data.data.viewed === 0, "BE-10: Duplicate view within 1 hour deduplicated");

  // BE-14 & BE-15: isFollowing
  console.log("-> Checking BE-14 & BE-15: isFollowing on search and members");
  const searchKhalil = await request("GET", "/feed/search?type=people&q=khalil", null, userA.token);
  assert("isFollowing" in searchKhalil.data.data.items[0], "BE-14: isFollowing on people search item");

  // BE-17: Mentions auto-parsing
  console.log("-> Checking BE-17: Mention auto-parsing");
  const mentionComment = await request(
    "POST",
    `/feed/posts/${b1Post.id}/comments`,
    { body: "Hello @khalil_k2210 from test suite" },
    userA.token
  );
  assert(mentionComment.status === 201, "BE-17: Comment created with mention");
  assert(mentionComment.data.data.mention?.handle === "khalil_k2210", "BE-17: Mention handle parsed correctly");
  await request("DELETE", `/feed/comments/${mentionComment.data.data.id}`, null, userA.token);

  // ==========================================
  // ROUND 3 VERIFICATIONS (BE-18, BE-20, BE-22, BE-23)
  // ==========================================
  console.log("\n--- ROUND 3 VERIFICATIONS (BE-18, BE-20, BE-22, BE-23) ---");

  // BE-18: Ineligible compliments and duplicate protection
  console.log("-> Checking BE-18: Ineligible compliments and duplicate protection");
  const sameGenderComp = await request(
    "POST",
    "/profiles/swipe",
    { action: "complement", targetUserId: userC.user._id, text: "Test compliment to same gender" },
    userA.token
  );
  assert(sameGenderComp.status === 400, "BE-18: Same-gender compliment rejected with 400");
  assert(sameGenderComp.data.code === "NOT_ELIGIBLE", "BE-18: Error code is NOT_ELIGIBLE");

  const feedProfileTariq = await request("GET", `/feed/users/${userC.user._id}`, null, userA.token);
  assert(feedProfileTariq.data.data.messageAction === "none", "BE-18: Same gender messageAction is 'none'");
  assert(feedProfileTariq.data.data.complimentSent === false, "BE-18: Same gender complimentSent is false");

  // Ensure like/compliment exists on User B
  await request("POST", "/profiles/swipe", { action: "like", targetUserId: userB.user._id }, userA.token);
  const dupComp = await request(
    "POST",
    "/profiles/swipe",
    { action: "complement", targetUserId: userB.user._id, text: "Duplicate attempt" },
    userA.token
  );
  assert(dupComp.status === 409, "BE-18: Duplicate compliment rejected with 409");
  assert(dupComp.data.code === "ALREADY_LIKED", "BE-18: Duplicate code is ALREADY_LIKED");

  const feedProfileKhalil = await request("GET", `/feed/users/${userB.user._id}`, null, userA.token);
  assert(feedProfileKhalil.data.data.complimentSent === true, "BE-18: Eligible target has complimentSent: true");

  // BE-20: Report reasons per target type
  console.log("-> Checking BE-20: Report reasons per target type");
  const postReasons = await request("GET", "/reports/reasons?targetType=post", null, userA.token);
  assert(postReasons.status === 200, "BE-20: GET /reports/reasons?targetType=post returned 200");
  assert(postReasons.data.data.reasons.some((r) => r.value === "inappropriate_content"), "BE-20: Contains inappropriate_content");
  assert(!postReasons.data.data.reasons.some((r) => r.value === "fake_profile"), "BE-20: Does not contain fake_profile for post");

  const invalidPostReport = await request(
    "POST",
    "/reports",
    { targetType: "post", postId: b1Post.id, reason: "fake_profile" },
    userA.token
  );
  assert(invalidPostReport.status === 400, "BE-20: Mismatched reason on post rejected with 400");
  assert(invalidPostReport.data.code === "INVALID_REPORT_REASON", "BE-20: Error code is INVALID_REPORT_REASON");

  // BE-22: Distinct Display Names
  console.log("-> Checking BE-22: Distinct Display Names");
  assert(feedProfileKhalil.data.data.displayName === "Khalil K.", "BE-22: User B display name is 'Khalil K.'");
  assert(feedProfileTariq.data.data.displayName === "Tariq M.", "BE-22: User C display name is 'Tariq M.'");

  // BE-23: Likes Count
  console.log("-> Checking BE-23: Likes Count");
  assert(typeof feedProfileTariq.data.data.likesCount === "number", "BE-23: likesCount is a number (likes received)");

  console.log("\n========================================");
  console.log(`Feed Test Summary: ${passed} Passed, ${failed} Failed`);
  console.log("========================================\n");
}

runFeedVerification().catch((err) => {
  console.error("Test Suite Error:", err);
  process.exit(1);
});

