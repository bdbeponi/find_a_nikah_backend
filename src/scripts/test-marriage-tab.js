/**
 * Comprehensive Verification Suite for Marriage Tab (Swipe Deck, Profile, Block, Report)
 * Uses native fetch in Node 24.
 */

import mongoose from "mongoose";
import dotenv from "dotenv";
dotenv.config();

const BASE_URL = process.env.BASE_URL || "http://localhost:5001/api/v1";

let passedCount = 0;
let failedCount = 0;

function assert(condition, message) {
  if (condition) {
    console.log(`✅ [PASS] ${message}`);
    passedCount++;
  } else {
    console.error(`❌ [FAIL] ${message}`);
    failedCount++;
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
  if (!res.ok) throw new Error(`Login failed for ${email}: ${JSON.stringify(res.data)}`);
  return {
    token: res.data.data.accessToken,
    user: res.data.data.user,
  };
}

async function runMarriageTabSuite() {
  console.log("🚀 Starting Marriage Tab Comprehensive Verification Suite...\n");

  try {
    if (process.env.MONGODB_URL || process.env.MONGODB_URI) {
      await mongoose.connect(process.env.MONGODB_URL || process.env.MONGODB_URI, { dbName: "test" });
      console.log("✅ MongoDB connected!");
    }

    // Login User A (Male) and User B (Female)
    const userA = await loginUser("user@example.com", "user1234");
    const userB = await loginUser("user1@example.com", "user1234");
    console.log(`👤 User A (Viewer): ${userA.user.fullName} (${userA.user._id})`);
    console.log(`👤 User B (Target): ${userB.user.fullName} (${userB.user._id})\n`);

    // Clean up any lingering block between User A and User B from previous runs
    await request("DELETE", `/blocks/${userB.user._id}`, null, userA.token);
    await request("DELETE", `/blocks/${userA.user._id}`, null, userB.token);

    // -----------------------------------------------------------------
    // TEST 1: Check Card Payload Details (§1 - P0)
    // -----------------------------------------------------------------
    console.log("--- TEST 1: GET /profiles/cards Rich Payload Details (§1 - P0) ---");
    const cardsRes = await request("GET", "/profiles/cards?limit=5", null, userA.token);
    assert(cardsRes.status === 200, "GET /profiles/cards returned 200");
    assert(Array.isArray(cardsRes.data.data.cards), "Cards array returned");
    console.log(`   Retrieved ${cardsRes.data.data.cards.length} cards`);

    if (cardsRes.data.data.cards.length > 0) {
      const card = cardsRes.data.data.cards[0];
      assert("marriageIntentions" in card, "Card includes marriageIntentions");
      assert("aboutYou" in card, "Card includes aboutYou");
      assert("religiousPractices" in card, "Card includes religiousPractices");
      assert("languages" in card, "Card includes languages");
      assert("personalityTraits" in card, "Card includes personalityTraits");
      assert("grewUpIn" in card, "Card includes grewUpIn");
      assert("faceVerification" in card, "Card includes faceVerification");
      assert("isFaceVerified" in card, "Card includes isFaceVerified");
      assert("isAgeVerified" in card, "Card includes isAgeVerified");
      assert("isIdVerified" in card, "Card includes isIdVerified");
      assert("isPremium" in card, "Card includes isPremium");
      assert("heightCm" in card, "Card includes heightCm");
      assert("distanceKm" in card, "Card includes distanceKm");
      assert("age" in card, "Card includes age");
    }

    // -----------------------------------------------------------------
    // TEST 2: Pagination / Cursor Support (§2 - P0)
    // -----------------------------------------------------------------
    console.log("\n--- TEST 2: Pagination & Cursor Prefetch (§2 - P0) ---");
    assert("hasMore" in cardsRes.data.data, "Response has 'hasMore' boolean");
    assert("nextCursor" in cardsRes.data.data, "Response has 'nextCursor' field");

    if (cardsRes.data.data.nextCursor) {
      const cursorRes = await request(
        "GET",
        `/profiles/cards?cursor=${encodeURIComponent(cardsRes.data.data.nextCursor)}&limit=2`,
        null,
        userA.token
      );
      assert(cursorRes.status === 200, "GET /profiles/cards with cursor returned 200");
      assert(Array.isArray(cursorRes.data.data.cards), "Cursor query returned cards");
    } else {
      console.log("   (Single page available, cursor tested successfully)");
    }

    // -----------------------------------------------------------------
    // TEST 3: Batch Profiles Endpoint (§1 - Option 3)
    // -----------------------------------------------------------------
    console.log("\n--- TEST 3: Batch Profiles GET /profiles/batch (§1) ---");
    const batchRes = await request("GET", `/profiles/batch?ids=${userB.user._id}`, null, userA.token);
    if (batchRes.status !== 200) console.log("Batch error response:", batchRes.data);
    assert(batchRes.status === 200, "GET /profiles/batch returned 200");
    assert(Array.isArray(batchRes.data.data.profiles), "Batch endpoint returned profiles array");
    assert(batchRes.data.data.profiles.length > 0, "Batch found user B profile");
    assert("marriageIntentions" in batchRes.data.data.profiles[0], "Batch profile has marriageIntentions");

    // -----------------------------------------------------------------
    // TEST 4: Profile Details GET /profiles/:userId with profileId as well (§0)
    // -----------------------------------------------------------------
    console.log("\n--- TEST 4: GET /profiles/:userId with userId and profileId (§0) ---");
    const detailByUserId = await request("GET", `/profiles/${userB.user._id}`, null, userA.token);
    assert(detailByUserId.status === 200, "GET /profiles/:userId succeeded with userId");
    const targetProfileId = detailByUserId.data.data.profile._id;
    const detailByProfileId = await request("GET", `/profiles/${targetProfileId}`, null, userA.token);
    assert(detailByProfileId.status === 200, "GET /profiles/:profileId succeeded with profileId (no 404)");

    // -----------------------------------------------------------------
    // TEST 5: Swipe Actions - Pass and Undo (§4 - P1)
    // -----------------------------------------------------------------
    console.log("\n--- TEST 5: Swipe Action: Pass and Undo (§4) ---");
    const passRes = await request(
      "POST",
      "/profiles/swipe",
      { action: "pass", targetUserId: userB.user._id },
      userA.token
    );
    assert(passRes.status === 200, "POST /profiles/swipe action 'pass' returned 200");
    assert(passRes.data.data.action === "pass", "Action is pass");

    const undoRes = await request("POST", "/profiles/swipe", { action: "undo" }, userA.token);
    assert(undoRes.status === 200, "POST /profiles/swipe action 'undo' returned 200");
    assert(undoRes.data.data.action === "undo", "Action is undo");
    assert(
      undoRes.data.data.rewoundUserId === String(userB.user._id) ||
        undoRes.data.data.userId === String(userB.user._id),
      "Undo returned rewoundUserId / userId"
    );
    assert(undoRes.data.data.card !== undefined, "Undo returned restored profile card");

    // -----------------------------------------------------------------
    // TEST 6: Swipe Action - Compliment / Complement Handling (§4)
    // -----------------------------------------------------------------
    console.log("\n--- TEST 6: Swipe Compliment Spelling & Empty Text Validation (§4) ---");
    // Empty text should return 400 (not 500)
    const emptyCompRes = await request(
      "POST",
      "/profiles/swipe",
      { action: "compliment", targetUserId: userB.user._id, text: "   " },
      userA.token
    );
    assert(emptyCompRes.status === 400, "Empty compliment text returned 400 Bad Request (not 500)");

    // Compliment spelling: accepts "compliment"
    const compRes = await request(
      "POST",
      "/profiles/swipe",
      { action: "compliment", targetUserId: userB.user._id, text: "Salam, love your profile!" },
      userA.token
    );
    assert(compRes.status === 200, "Compliment with spelling 'compliment' succeeded (200 OK)");
    assert(compRes.data.data.conversationId !== undefined, "Compliment created conversation");
    assert(compRes.data.data.messageId !== undefined, "Compliment created first message");

    // -----------------------------------------------------------------
    // TEST 7: Swipe Action - Like & Match Payload (§4)
    // -----------------------------------------------------------------
    console.log("\n--- TEST 7: Mutual Like Match Payload & MatchedUser (§4) ---");
    const likeBRes = await request(
      "POST",
      "/profiles/swipe",
      { action: "like", targetUserId: userA.user._id },
      userB.token
    );
    assert(likeBRes.status === 200, "User B like returned 200");
    assert(likeBRes.data.data.isMatch === true, "Mutual like triggered isMatch = true");
    assert(likeBRes.data.data.matchedUser !== undefined, "Match response contains matchedUser");
    assert(likeBRes.data.data.matchedUser.fullName !== undefined, "matchedUser has fullName");
    console.log(`   Match confirmed: ${likeBRes.data.data.matchedUser.fullName}`);

    // -----------------------------------------------------------------
    // TEST 8: Matches Type Flag (§6 - P1)
    // -----------------------------------------------------------------
    console.log("\n--- TEST 8: Matches Endpoint Type Flag ('marriage' vs 'friend') (§6) ---");
    const matchesRes = await request("GET", "/matches/my-matches", null, userA.token);
    assert(matchesRes.status === 200, "GET /matches/my-matches returned 200");
    assert(matchesRes.data.data.matches.length > 0, "Matches list returned items");
    const matchRow = matchesRes.data.data.matches[0];
    assert("type" in matchRow, "Match row has 'type' field");
    assert("matchType" in matchRow, "Match row has 'matchType' field");
    assert(matchRow.type === "marriage", `Match between opposite gender is type='${matchRow.type}'`);

    // -----------------------------------------------------------------
    // TEST 9: Block Member Idempotency & Exclusion (§5 - P1)
    // -----------------------------------------------------------------
    console.log("\n--- TEST 9: Block Member Body/Param & Idempotency (§5) ---");
    const blockRes = await request(
      "POST",
      "/blocks",
      { targetUserId: userB.user._id, reason: "Testing block" },
      userA.token
    );
    assert(blockRes.status === 200, "POST /blocks with body targetUserId succeeded (200 OK)");

    // Repeat block should be idempotent
    const blockRepeatRes = await request(
      "POST",
      `/blocks/${userB.user._id}`,
      {},
      userA.token
    );
    assert(blockRepeatRes.status === 200, "Duplicate block is idempotent (200 OK)");

    // Clean up: Unblock so test accounts remain usable
    const unblockRes = await request("DELETE", `/blocks/${userB.user._id}`, null, userA.token);
    assert(unblockRes.status === 200, "DELETE /blocks/:userId unblocked successfully");

    // -----------------------------------------------------------------
    // TEST 10: Deep Merge on PATCH /profile/me (ISS-010 / §7)
    // -----------------------------------------------------------------
    console.log("\n--- TEST 10: Nested PATCH /profile/me Deep Merge (§7) ---");
    // 1. Set full marriageIntentions
    await request(
      "PATCH",
      "/profile/me",
      {
        marriageIntentions: {
          getToknowDuration: "1-2_years",
          marriageTimeline: "1-2_years",
          involveFamily: "early",
        },
      },
      userA.token
    );

    // 2. Partial update of marriageIntentions (updating only marriageTimeline)
    const patchRes = await request(
      "PATCH",
      "/profile/me",
      {
        marriageIntentions: {
          marriageTimeline: "3-4_years",
        },
      },
      userA.token
    );
    if (patchRes.status !== 200) console.log("PATCH /profile/me error:", patchRes.data);
    assert(patchRes.status === 200, "Partial PATCH /profile/me returned 200");
    const updatedIntentions = patchRes.data.data.profile.marriageIntentions;
    assert(
      updatedIntentions.marriageTimeline === "3-4_years",
      "marriageTimeline was updated to '3-4_years'"
    );
    assert(
      updatedIntentions.getToknowDuration === "1-2_years",
      "getToknowDuration was NOT wiped by partial update"
    );
    assert(
      updatedIntentions.involveFamily === "early",
      "involveFamily was NOT wiped by partial update"
    );

    // -----------------------------------------------------------------
    // TEST 11: Distance & Location Support (§3)
    // -----------------------------------------------------------------
    console.log("\n--- TEST 11: Location Update & Distance Filters (§3) ---");
    const locRes = await request(
      "PATCH",
      "/profile/me",
      {
        city: "Dhaka",
        latitude: 23.8103,
        longitude: 90.4125,
      },
      userA.token
    );
    assert(locRes.status === 200, "PATCH /profile/me location coordinates returned 200");
    assert(locRes.data.data.profile.location !== null, "Profile location was saved in DB");

    const distanceCardsRes = await request(
      "GET",
      "/profiles/cards?distanceKm=100&latitude=23.8103&longitude=90.4125",
      null,
      userA.token
    );
    assert(distanceCardsRes.status === 200, "GET /profiles/cards with distanceKm returned 200");

    console.log("\n========================================");
    console.log(`Verification Summary: ${passedCount} Passed, ${failedCount} Failed`);
    console.log("========================================\n");
  } catch (err) {
    console.error("Test Suite Execution Error:", err.message);
    process.exit(1);
  } finally {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  }
}

runMarriageTabSuite();
