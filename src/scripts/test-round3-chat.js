/**
 * Verification Script for Round 3 Chat Requests (§0 to §11)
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

async function runRound3Tests() {
  console.log("🚀 Starting Round 3 Chat Verification Suite...\n");

  const userA = await loginUser("user@example.com", "user1234");
  const userB = await loginUser("user1@example.com", "user1234");

  // Unblock if blocked
  await request("DELETE", `/blocks/${userB.user._id}`, null, userA.token);
  await request("DELETE", `/blocks/${userA.user._id}`, null, userB.token);

  // Ensure active match between A and B
  await request("POST", `/likes/${userB.user._id}`, {}, userA.token);
  await request("POST", `/likes/${userA.user._id}`, {}, userB.token);

  // 1. Open conversation
  console.log("--- TEST 1: Open conversation & check canMessage & blockedBy (§1) ---");
  const openRes = await request("POST", `/conversations/${userB.user._id}`, {}, userA.token);
  assert(openRes.status === 200 || openRes.status === 201, "Conversation opened (200/201)");
  const convo = openRes.data.data;
  const conversationId = convo._id;
  assert("canMessage" in convo, "Conversation row has canMessage");
  assert(convo.canMessage === true, "canMessage is true for active match/convo");
  assert("blockedBy" in convo, "Conversation row has blockedBy");
  assert(convo.blockedBy === null, "blockedBy is null when no block");

  // 2. GET /conversations list & chatSlots (§1 & §4)
  console.log("\n--- TEST 2: GET /conversations list & chatSlots (§1 & §4) ---");
  const listRes = await request("GET", "/conversations", null, userA.token);
  assert(listRes.status === 200, "GET /conversations returned 200");
  assert("chatSlots" in listRes.data.data, "Response has chatSlots");
  assert("limit" in listRes.data.data.chatSlots, "chatSlots has limit");
  assert("used" in listRes.data.data.chatSlots, "chatSlots has used");
  const convoRow = listRes.data.data.conversations.find((c) => String(c._id) === String(conversationId));
  assert(convoRow !== undefined, "Conversation found in list");
  assert("canMessage" in convoRow, "Row has canMessage");
  assert("blockedBy" in convoRow, "Row has blockedBy");
  assert("lastMessageType" in convoRow, "Row has lastMessageType");

  // 3. Flexible lookup: GET /conversations/:id by partner userId (§9)
  console.log("\n--- TEST 3: Flexible lookup by partner userId (§9) ---");
  const flexRes = await request("GET", `/conversations/${userB.user._id}`, null, userA.token);
  assert(flexRes.status === 200, "GET /conversations/:partnerUserId returned 200 without 404");
  assert(flexRes.data.data._id === conversationId, "Resolved to correct conversationId");

  // 4. Send message & delete for everyone within 1 hour (§3)
  console.log("\n--- TEST 4: Delete for everyone within 1 hour (§3) ---");
  const sendRes = await request(
    "POST",
    `/conversations/${conversationId}/messages`,
    { text: "Temporary message to be deleted for everyone" },
    userA.token
  );
  assert(sendRes.status === 201, "Message sent (201)");
  const sentMsgId = sendRes.data.data._id;

  const delEveryoneRes = await request(
    "DELETE",
    `/messages/${sentMsgId}?scope=everyone`,
    null,
    userA.token
  );
  assert(delEveryoneRes.status === 200, "DELETE ?scope=everyone returned 200");
  assert(delEveryoneRes.data.data.deletedForEveryone === true, "deletedForEveryone is true");

  // Verify deleted-for-everyone state in GET /messages/:id
  const getMsgRes = await request("GET", `/messages/${sentMsgId}`, null, userB.token);
  assert(getMsgRes.status === 200, "Receiver can fetch message details");
  assert(getMsgRes.data.data.text === "", "Text is blanked for receiver");
  assert(getMsgRes.data.data.deletedForEveryone === true, "deletedForEveryone is true");

  // 5. Exclude deleted-for-me rows from GET /conversations/:id/messages (§0.4 & §9)
  console.log("\n--- TEST 5: Exclude deleted-for-me rows from messages list (§0.4) ---");
  const sendMsg2 = await request(
    "POST",
    `/conversations/${conversationId}/messages`,
    { text: "Message to be deleted for me only" },
    userA.token
  );
  const msg2Id = sendMsg2.data.data._id;
  await request("DELETE", `/messages/${msg2Id}`, null, userA.token); // delete for me

  const msgsListRes = await request("GET", `/conversations/${conversationId}/messages`, null, userA.token);
  const userASeesMsg2 = msgsListRes.data.data.messages.some((m) => String(m._id) === String(msg2Id));
  assert(userASeesMsg2 === false, "Deleted-for-me message is completely excluded from list");

  // 6. Settings API GET and PATCH /me/settings (§8)
  console.log("\n--- TEST 6: Settings API GET and PATCH /me/settings (§8) ---");
  const getSettingsRes = await request("GET", "/me/settings", null, userA.token);
  assert(getSettingsRes.status === 200, "GET /me/settings returned 200");
  assert("readReceipts" in getSettingsRes.data.data, "Settings has readReceipts");
  assert("showOnlineStatus" in getSettingsRes.data.data, "Settings has showOnlineStatus");

  const patchSettingsRes = await request(
    "PATCH",
    "/me/settings",
    { showOnlineStatus: false, readReceipts: false },
    userA.token
  );
  assert(patchSettingsRes.status === 200, "PATCH /me/settings returned 200");
  assert(patchSettingsRes.data.data.showOnlineStatus === false, "showOnlineStatus updated to false");
  assert(patchSettingsRes.data.data.readReceipts === false, "readReceipts updated to false");

  // Re-enable settings
  await request("PATCH", "/me/settings", { showOnlineStatus: true, readReceipts: true }, userA.token);

  // 7. GET /me exposes chatSlots (§4)
  console.log("\n--- TEST 7: GET /me exposes chatSlots (§4) ---");
  const meRes = await request("GET", "/me", null, userA.token);
  assert(meRes.status === 200, "GET /me returned 200");
  assert("chatSlots" in meRes.data.data, "GET /me includes chatSlots");

  // 8. Device push token reassignment (§6.5)
  console.log("\n--- TEST 8: Device push token reassignment (§6.5) ---");
  const testPushToken = "fcm_test_token_round3_" + Date.now();
  const regARes = await request("POST", "/devices", { token: testPushToken, platform: "android" }, userA.token);
  assert(regARes.status === 200, "Registered token to User A");

  const regBRes = await request("POST", "/devices", { token: testPushToken, platform: "android" }, userB.token);
  assert(regBRes.status === 200, "Reassigned token to User B");

  // 9. Block behavior & canMessage: false, blockedBy: 'them' (§1 & §2)
  console.log("\n--- TEST 9: Block behavior & canMessage/blockedBy contract (§1 & §2) ---");
  await request("POST", `/blocks/${userB.user._id}`, {}, userA.token); // User A blocks User B

  // User B's view of conversation with User A
  const bConvoRes = await request("GET", `/conversations/${conversationId}`, null, userB.token);
  assert(bConvoRes.status === 200, "User B gets conversation");
  assert(bConvoRes.data.data.canMessage === false, "canMessage is false for blocked user");
  assert(bConvoRes.data.data.blockedBy === "them", "blockedBy is 'them' for blocked user");
  assert(bConvoRes.data.data.partner.isOnline === false, "Blocker isOnline is hidden (false)");
  assert(bConvoRes.data.data.partner.lastActiveAt === null, "Blocker lastActiveAt is hidden (null)");

  // Clean up: Unblock User B
  await request("DELETE", `/blocks/${userB.user._id}`, null, userA.token);

  console.log("\n========================================");
  console.log(`Round 3 Test Summary: ${passed} Passed, ${failed} Failed`);
  console.log("========================================\n");
}

runRound3Tests().catch((err) => {
  console.error("Test Suite Error:", err);
  process.exit(1);
});
