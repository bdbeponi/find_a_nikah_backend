import "../config/loadEnv.js";
import connectDB from "../db/index.js";
import { User } from "../models/user.model.js";
import { Match, orderPair } from "../models/match.model.js";
import { Conversation } from "../models/conversation.model.js";
import { Message } from "../models/message.model.js";
import { signAccessToken } from "../utils/jwt.js";
import { io as ioClient } from "socket.io-client";

const BASE_URL = `http://localhost:${process.env.PORT || 5001}/api/v1`;
const SOCKET_URL = `http://localhost:${process.env.PORT || 5001}`;

const request = async (endpoint, options = {}, token) => {
  const url = `${BASE_URL}${endpoint}`;
  const headers = {
    "Content-Type": "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...options.headers,
  };

  const res = await fetch(url, {
    ...options,
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  const json = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, data: json };
};

const runSuite = async () => {
  console.log("🚀 Starting Comprehensive Mobile Chat & Backend Verification Suite...\n");

  await connectDB();

  // Test accounts from mobile team
  let userA = await User.findOne({ email: "user@example.com" });
  let userB = await User.findOne({ email: "user1@example.com" });

  if (!userA || !userB) {
    const users = await User.find({ accountStatus: "active" }).limit(2);
    userA = users[0];
    userB = users[1];
  }

  const tokenA = signAccessToken(userA);
  const tokenB = signAccessToken(userB);

  console.log(`👤 User A: ${userA.fullName} (${userA._id})`);
  console.log(`👤 User B: ${userB.fullName} (${userB._id})\n`);

  // Ensure active match
  const pair = orderPair(userA._id, userB._id);
  let match = await Match.findOne({ userA: pair.userA, userB: pair.userB });
  if (!match) {
    match = await Match.create({
      ...pair,
      status: "active",
      matchedAt: new Date(),
    });
  } else if (match.status !== "active") {
    match.status = "active";
    await match.save();
  }

  // Ensure conversation
  let convo = await Conversation.findOne({
    participants: { $all: [userA._id, userB._id], $size: 2 },
  });
  if (!convo) {
    convo = await Conversation.create({
      participants: [userA._id, userB._id],
      matchId: match._id,
    });
  }
  const conversationId = String(convo._id);
  console.log(`💬 Conversation ID: ${conversationId}\n`);

  let testPassed = 0;
  let testFailed = 0;

  const assert = (name, condition, details = "") => {
    if (condition) {
      console.log(`✅ [PASS] ${name}`);
      testPassed++;
    } else {
      console.error(`❌ [FAIL] ${name} ${details}`);
      testFailed++;
    }
  };

  // 1. Send normal message
  console.log("--- TEST 1: Send Message ---");
  const sendRes1 = await request(
    `/conversations/${conversationId}/messages`,
    { method: "POST", body: { text: "Original Message for Quoting" } },
    tokenA
  );
  assert("POST /conversations/:id/messages returned 201", sendRes1.status === 201);
  const msg1 = sendRes1.data?.data;
  assert("Message 1 has ID", Boolean(msg1?._id));

  // 2. Send reply message (Quoted message)
  console.log("\n--- TEST 2: Send Reply (Quoted Message) ---");
  const replyRes = await request(
    `/conversations/${conversationId}/messages`,
    {
      method: "POST",
      body: {
        text: "This is a reply to the original message",
        replyToId: msg1._id,
      },
    },
    tokenB
  );
  assert("POST reply message returned 201", replyRes.status === 201);
  const replyMsg = replyRes.data?.data;
  assert("Reply has replyToId matching original message", String(replyMsg?.replyToId) === String(msg1._id));
  assert("Reply has populated replyTo object with original text", replyMsg?.replyTo?.text === "Original Message for Quoting");

  // 3. Get messages with populated replyTo
  console.log("\n--- TEST 3: Get Messages with Populated replyTo ---");
  const getMsgsRes = await request(
    `/conversations/${conversationId}/messages?limit=10`,
    { method: "GET" },
    tokenA
  );
  assert("GET /conversations/:id/messages returned 200", getMsgsRes.status === 200);
  const msgs = getMsgsRes.data?.data?.messages || [];
  const foundReply = msgs.find((m) => String(m._id) === String(replyMsg._id));
  assert("Retrieved message has populated replyTo", Boolean(foundReply?.replyTo?.text));

  // 4. Mute Conversation
  console.log("\n--- TEST 4: Mute / Unmute Conversation ---");
  const muteRes = await request(
    `/conversations/${conversationId}/mute`,
    { method: "PATCH", body: { muted: true } },
    tokenA
  );
  assert("PATCH /conversations/:id/mute returned 200", muteRes.status === 200);
  assert("Mute status is true", muteRes.data?.data?.isMuted === true);

  const convoRes = await request(`/conversations/${conversationId}`, { method: "GET" }, tokenA);
  assert("GET /conversations/:id reports isMuted = true", convoRes.data?.data?.isMuted === true);

  const unmuteRes = await request(
    `/conversations/${conversationId}/mute`,
    { method: "PATCH", body: { muted: false } },
    tokenA
  );
  assert("Unmute returned 200", unmuteRes.status === 200);

  // 5. Clear chat (delete all messages for me)
  console.log("\n--- TEST 5: Clear Chat (DELETE /conversations/:id/messages) ---");
  const clearRes = await request(
    `/conversations/${conversationId}/messages`,
    { method: "DELETE" },
    tokenA
  );
  assert("DELETE /conversations/:id/messages returned 200", clearRes.status === 200);

  const msgsAfterClearA = await request(`/conversations/${conversationId}/messages?limit=5`, { method: "GET" }, tokenA);
  const clearedMsgs = msgsAfterClearA.data?.data?.messages || [];
  assert("User A sees messages with deletedForMe = true and blank text", clearedMsgs.every((m) => m.deletedForMe === true && m.text === ""));

  const msgsAfterClearB = await request(`/conversations/${conversationId}/messages?limit=5`, { method: "GET" }, tokenB);
  const userBMsgs = msgsAfterClearB.data?.data?.messages || [];
  assert("User B still sees original message text intact", userBMsgs.some((m) => m.text.length > 0));

  // 6. Test Report with targetUserId and reportedUserId and inappropriate_content
  console.log("\n--- TEST 6: Report Endpoint Keys & Reasons ---");
  const reportRes = await request(
    `/reports`,
    {
      method: "POST",
      body: {
        targetUserId: userB._id,
        reason: "inappropriate_content",
        description: "Test reporting with targetUserId and inappropriate_content",
      },
    },
    tokenA
  );
  assert(
    "POST /reports with targetUserId & inappropriate_content succeeded (201 or 409 duplicate)",
    reportRes.status === 201 || reportRes.status === 409,
    JSON.stringify(reportRes.data)
  );

  // 7. Test Blocks listing shape
  console.log("\n--- TEST 7: Blocks Listing Shape ---");
  const blocksRes = await request(`/blocks`, { method: "GET" }, tokenA);
  assert("GET /blocks returned 200", blocksRes.status === 200);
  assert("GET /blocks returned blocks array and pagination", Array.isArray(blocksRes.data?.data?.blocks) && "hasNext" in (blocksRes.data?.data?.pagination || {}));

  // 8. Test Device registration endpoints
  console.log("\n--- TEST 8: Device Push Token Endpoints ---");
  const regDevRes = await request(
    `/devices`,
    {
      method: "POST",
      body: { token: "fcm_test_token_12345", platform: "android" },
    },
    tokenA
  );
  assert("POST /devices returned 200", regDevRes.status === 200);

  const unregDevRes = await request(
    `/devices/fcm_test_token_12345`,
    { method: "DELETE" },
    tokenA
  );
  assert("DELETE /devices/:token returned 200", unregDevRes.status === 200);

  // 9. Test Unmatched endpoints
  console.log("\n--- TEST 9: Unmatched Matches Endpoints ---");
  const unmatchListRes1 = await request(`/matches?status=unmatched`, { method: "GET" }, tokenA);
  assert("GET /matches?status=unmatched returned 200", unmatchListRes1.status === 200);

  const unmatchListRes2 = await request(`/matches/unmatched`, { method: "GET" }, tokenA);
  assert("GET /matches/unmatched returned 200", unmatchListRes2.status === 200);

  // 10. Test Partner Public Profile (matched partner can view)
  console.log("\n--- TEST 10: Partner Public Profile by ID ---");
  const partnerProfileRes = await request(`/profiles/${userB._id}`, { method: "GET" }, tokenA);
  assert("GET /profiles/:partnerId returned 200 for matched partner", partnerProfileRes.status === 200, JSON.stringify(partnerProfileRes.data));

  // 11. Test Realtime Socket.IO: Typing, Standardized Receipts, Presence
  console.log("\n--- TEST 11: Realtime Socket.IO Protocol ---");
  await new Promise((resolve) => {
    let socketA, socketB;
    let timer = setTimeout(() => {
      assert("Socket timeout", false);
      if (socketA) socketA.disconnect();
      if (socketB) socketB.disconnect();
      resolve();
    }, 10000);

    socketB = ioClient(SOCKET_URL, {
      auth: { token: tokenB },
      transports: ["websocket"],
    });

    socketB.on("connect", () => {
      console.log("   🔌 Socket B connected");

      socketA = ioClient(SOCKET_URL, {
        auth: { token: tokenA },
        transports: ["websocket"],
      });

      socketA.on("connect", () => {
        console.log("   🔌 Socket A connected");

        // Join room with ack callback
        socketA.emit("conversation:join", { conversationId }, (ackA) => {
          assert("Socket A conversation:join ack received", ackA?.success === true);
        });

        socketB.emit("conversation:join", { conversationId }, (ackB) => {
          assert("Socket B conversation:join ack received", ackB?.success === true);

          // Socket A sends typing with ack
          socketA.emit("typing", { conversationId }, (typeAck) => {
            assert("Socket A typing ack received", typeAck?.success === true);
          });
        });
      });

      // Socket B listens for typing
      socketB.on("typing", (data) => {
        console.log("   ⌨️ Socket B received typing event:", data);
        assert("Socket B received typing event with conversationId and from", String(data?.conversationId) === conversationId && String(data?.from) === String(userA._id));

        // Socket A sends message via socket
        socketA.emit(
          "message:send",
          {
            conversationId,
            text: "Testing real-time message with receipt standardization",
          },
          (sendAck) => {
            assert("Socket A message:send ack received", sendAck?.success === true);
          }
        );
      });

      // Socket B listens for message:new
      socketB.on("message:new", (newMsg) => {
        console.log("   📨 Socket B received message:new:", newMsg?.text);
        assert("Socket B received message:new", Boolean(newMsg?._id));

        // Socket B emits message:delivered
        socketB.emit("message:delivered", { messageId: newMsg._id }, (delAck) => {
          assert("Socket B message:delivered ack received", delAck?.success === true);
        });
      });

      // Socket A listens for standardized message:delivered
      socketA.on("message:delivered", (receipt) => {
        console.log("   📬 Socket A received standardized message:delivered:", receipt);
        assert("message:delivered has conversationId, messageIds, by, at", Boolean(receipt?.conversationId && receipt?.messageIds && receipt?.by && receipt?.at));

        // Socket B emits message:seen
        socketB.emit("message:seen", { conversationId }, (seenAck) => {
          assert("Socket B message:seen ack received", seenAck?.success === true);
        });
      });

      // Socket A listens for standardized message:seen
      socketA.on("message:seen", (receipt) => {
        console.log("   👁️ Socket A received standardized message:seen:", receipt);
        assert("message:seen has conversationId, messageIds, by, at", Boolean(receipt?.conversationId && receipt?.messageIds && receipt?.by && receipt?.at));

        clearTimeout(timer);
        socketA.disconnect();
        socketB.disconnect();
        resolve();
      });
    });
  });

  console.log(`\n========================================`);
  console.log(`Verification Summary: ${testPassed} Passed, ${testFailed} Failed`);
  console.log(`========================================\n`);

  process.exit(testFailed === 0 ? 0 : 1);
};

runSuite().catch((err) => {
  console.error("Test suite error:", err);
  process.exit(1);
});
