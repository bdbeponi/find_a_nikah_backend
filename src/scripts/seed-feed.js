/**
 * Comprehensive Seed Script for Feed Tab
 * Seeds 65+ Posts, Handles, Like Records, 25+ Comments, Nested Replies,
 * and Same-Gender / Blocked accounts for Locked Profile Testing.
 */

import mongoose from "mongoose";
import dotenv from "dotenv";
import bcrypt from "bcrypt";
dotenv.config();

import { User } from "../models/user.model.js";
import { Profile } from "../models/profile.model.js";
import { FeedTopic } from "../models/feedTopic.model.js";
import { FeedPost } from "../models/feedPost.model.js";
import { FeedComment } from "../models/feedComment.model.js";
import { FeedLike } from "../models/feedLike.model.js";
import { Block } from "../models/block.model.js";

async function seedFeed() {
  console.log("🌱 Starting Comprehensive Feed Seeding...");
  await mongoose.connect(process.env.MONGODB_URL);

  // 1. Seed Topics
  const topicsData = [
    {
      name: "All things marriage",
      slug: "all-things-marriage",
      description: "Discussions, advice, and journeys towards Nikah",
      sortOrder: 1,
      canPost: true,
      isActive: true,
    },
    {
      name: "Random",
      slug: "random",
      description: "Everyday thoughts, reflections, and chit-chat",
      sortOrder: 2,
      canPost: true,
      isActive: true,
    },
    {
      name: "Fun & Laughs",
      slug: "fun-and-laughs",
      description: "Light-hearted halal humor and banter",
      sortOrder: 3,
      canPost: true,
      isActive: true,
    },
    {
      name: "Converts / Reverts",
      slug: "converts-reverts",
      description: "Support, stories, and guidance for new Muslims",
      sortOrder: 4,
      canPost: true,
      isActive: true,
    },
    {
      name: "Announcements",
      slug: "announcements",
      description: "Official team announcements and app updates",
      sortOrder: 5,
      canPost: false,
      isActive: true,
    },
  ];

  const topicDocs = [];
  for (const t of topicsData) {
    const doc = await FeedTopic.findOneAndUpdate(
      { slug: t.slug },
      { $set: t },
      { upsert: true, new: true }
    );
    topicDocs.push(doc);
  }
  console.log("✅ Seeded 5 Feed Topics");

  // 2. Setup Test Accounts (User A, User B, User C - Same Gender Male, User D - Blocked)
  const passwordHash = await bcrypt.hash("user1234", 10);

  let userA = await User.findOne({ email: "user@example.com" });
  let userB = await User.findOne({ email: "user1@example.com" });

  if (!userA || !userB) {
    console.error("❌ Test users user@example.com and user1@example.com not found!");
    process.exit(1);
  }

  userA.fullName = "Ayat Noor";
  userA.handle = "ayat_n4821";
  userA.gender = "male";
  await userA.save();

  userB.fullName = "Khalil Khan";
  userB.handle = "khalil_k2210";
  userB.gender = "female";
  await userB.save();

  // Create User C (Male, for same-gender partial access test)
  let userC = await User.findOne({ email: "user_male@example.com" });
  if (!userC) {
    userC = await User.create({
      fullName: "Tariq Mahmood",
      email: "user_male@example.com",
      password: "user1234",
      gender: "male",
      handle: "tariq_m8821",
      isVerified: true,
      isOnboardingComplete: true,
      accountStatus: "active",
    });
  } else {
    userC.password = "user1234";
    userC.accountStatus = "active";
    userC.handle = "tariq_m8821";
    await userC.save();
  }
  await Profile.findOneAndUpdate(
    { userId: userC._id },
    {
      $set: {
        userId: userC._id,
        gender: "male",
        dateOfBirth: new Date("1996-05-15"),
        aboutMe: "Software engineer in Dhaka, looking for a pious partner.",
        country: "Bangladesh",
        profileStatus: "published",
        isDiscoverable: true,
        marriageIntentions: {
          getToknowDuration: "1_year",
          marriageTimeline: "1-2_years",
          involveFamily: "Immediately",
        },
        aboutYou: { bornMuslim: true, haveChildren: false },
      },
    },
    { upsert: true }
  );

  // Create User D (Blocked partner, for locked access test)
  let userD = await User.findOne({ email: "user_blocked@example.com" });
  if (!userD) {
    userD = await User.create({
      fullName: "Zayd Blocked",
      email: "user_blocked@example.com",
      password: "user1234",
      gender: "female",
      handle: "zayd_b1234",
      isVerified: false,
      isOnboardingComplete: true,
      accountStatus: "active",
    });
  } else {
    userD.password = "user1234";
    userD.accountStatus = "active";
    userD.handle = "zayd_b1234";
    await userD.save();
  }
  await Profile.findOneAndUpdate(
    { userId: userD._id },
    {
      $set: {
        userId: userD._id,
        gender: "female",
        dateOfBirth: new Date("1998-02-10"),
        aboutMe: "Locked profile test account.",
        country: "Bangladesh",
        profileStatus: "published",
        isDiscoverable: true,
      },
    },
    { upsert: true }
  );

  // Set block between User A and User D
  await Block.findOneAndUpdate(
    { blockerId: userA._id, blockedUserId: userD._id },
    { $set: { blockerId: userA._id, blockedUserId: userD._id } },
    { upsert: true }
  );

  // Create User E (Farhan Siddique)
  let userE = await User.findOne({ email: "farhan@example.com" });
  if (!userE) {
    userE = await User.create({
      fullName: "Farhan Siddique",
      email: "farhan@example.com",
      password: "user1234",
      gender: "male",
      handle: "farhan_s5512",
      isVerified: true,
      isOnboardingComplete: true,
      accountStatus: "active",
    });
  } else {
    userE.fullName = "Farhan Siddique";
    userE.handle = "farhan_s5512";
    await userE.save();
  }

  // Create User F (Amina Rashid)
  let userF = await User.findOne({ email: "amina@example.com" });
  if (!userF) {
    userF = await User.create({
      fullName: "Amina Rashid",
      email: "amina@example.com",
      password: "user1234",
      gender: "female",
      handle: "amina_r3301",
      isVerified: true,
      isOnboardingComplete: true,
      accountStatus: "active",
    });
  } else {
    userF.fullName = "Amina Rashid";
    userF.handle = "amina_r3301";
    await userF.save();
  }

  console.log(`✅ Accounts Ready:`);
  console.log(`   - User A (Male, Viewer): user@example.com / user1234 (@${userA.handle}) -> "Ayat N."`);
  console.log(`   - User B (Female, Target): user1@example.com / user1234 (@${userB.handle}) -> "Khalil K."`);
  console.log(`   - User C (Male, Same-Gender / Partial): user_male@example.com / user1234 (@${userC.handle}) -> "Tariq M."`);
  console.log(`   - User D (Blocked by A / Locked): user_blocked@example.com / user1234 (@${userD.handle}) -> "Zayd B."`);
  console.log(`   - User E (Male Community Member): farhan@example.com (@${userE.handle}) -> "Farhan S."`);
  console.log(`   - User F (Female Community Member): amina@example.com (@${userF.handle}) -> "Amina R."`);

  // 3. Clear existing feed test items
  const seedAuthors = [userA._id, userB._id, userC._id, userD._id, userE._id, userF._id];
  await FeedPost.deleteMany({ authorId: { $in: seedAuthors } });
  await FeedComment.deleteMany({ authorId: { $in: seedAuthors } });
  await FeedLike.deleteMany({ userId: { $in: seedAuthors } });

  // 4. Seed 65+ Posts with varied topics and engagement
  const marriageTopic = topicDocs.find((t) => t.slug === "all-things-marriage");
  const randomTopic = topicDocs.find((t) => t.slug === "random");
  const funTopic = topicDocs.find((t) => t.slug === "fun-and-laughs");
  const convertsTopic = topicDocs.find((t) => t.slug === "converts-reverts");

  const sampleTexts = [
    "What is your biggest advice for pre-marital discussions? Clear expectations are key.",
    "Tea always wins at 3 AM. Agree or disagree?",
    "May Allah bless everyone seeking righteous companionship with peace and ease this week.",
    "How do you approach discussing financial management before getting married?",
    "The importance of patience (Sabr) in finding the right spouse cannot be overstated.",
    "Best books for understanding rights and responsibilities in an Islamic marriage?",
    "Funny wedding moments: what is the most humorous thing that happened at your Nikah?",
    "Welcoming new reverts: what community support was most helpful in your first year?",
    "Navigating cultural differences while staying rooted in Islamic values.",
    "Daily reminder: Tahajjud prayers open doors that seemed permanently shut.",
  ];

  console.log("📝 Generating 65+ feed posts...");
  const createdPosts = [];

  const postAuthorList = [userA, userB, userC, userE, userF];
  for (let i = 1; i <= 65; i++) {
    const author = postAuthorList[i % postAuthorList.length];
    const topic = i % 4 === 0 ? marriageTopic : i % 4 === 1 ? funTopic : i % 4 === 2 ? randomTopic : convertsTopic;
    const baseText = sampleTexts[i % sampleTexts.length];
    const body = `${baseText} (Community reflection #${i})`;

    const post = await FeedPost.create({
      authorId: author._id,
      topicId: topic._id,
      body,
      likeCount: 0,
      commentCount: 0,
      viewCount: Math.floor(10 + Math.random() * 500),
      createdAt: new Date(Date.now() - (65 - i) * 3600 * 1000), // Spaced by 1 hour
    });
    createdPosts.push(post);
  }

  // Seed Deleted Post for 410 checks
  const deletedPost = await FeedPost.create({
    authorId: userB._id,
    topicId: randomTopic._id,
    body: "This post was drafted in error and removed.",
    isDeleted: true,
    deletedAt: new Date(),
  });
  console.log(`✅ Seeded 65 active posts and 1 deleted post (ID: ${deletedPost._id})`);

  // Target post for comments & replies tests: createdPosts[1]
  const targetPost = createdPosts[1];

  // 5. Seed Real Likes (Matching likeCount strictly with FeedLike records)
  console.log("❤️ Seeding verified FeedLike documents...");
  // User A likes targetPost
  await FeedLike.create({ userId: userA._id, targetType: "post", targetId: targetPost._id });
  // User C likes targetPost
  await FeedLike.create({ userId: userC._id, targetType: "post", targetId: targetPost._id });
  targetPost.likeCount = 2;
  await targetPost.save();

  // 6. Seed 25 Top-Level Comments on targetPost
  console.log("💬 Seeding 25 top-level comments and 6 nested replies...");
  const topComments = [];
  const commentAuthors = [userA, userC, userE, userF];
  for (let c = 1; c <= 25; c++) {
    const cAuthor = commentAuthors[c % commentAuthors.length];
    const comment = await FeedComment.create({
      postId: targetPost._id,
      authorId: cAuthor._id,
      body: `Insightful comment #${c}: I completely agree with this perspective.`,
      likeCount: c === 1 ? 2 : 0,
      replyCount: c === 1 ? 6 : 0,
      createdAt: new Date(Date.now() - (30 - c) * 60 * 1000),
    });
    topComments.push(comment);
  }

  // Update targetPost commentCount: 25 top-level + 6 replies = 31 total comments
  targetPost.commentCount = 31;
  await targetPost.save();

  // Seed 6 nested replies on topComment 1 (to test GET /comments/:id/replies)
  const mainComment = topComments[0];
  // Seed likes on mainComment
  await FeedLike.create({ userId: userB._id, targetType: "comment", targetId: mainComment._id });
  await FeedLike.create({ userId: userC._id, targetType: "comment", targetId: mainComment._id });

  const replyAuthors = [userB, userE, userF];
  for (let r = 1; r <= 6; r++) {
    const rAuthor = replyAuthors[r % replyAuthors.length];
    await FeedComment.create({
      postId: targetPost._id,
      authorId: rAuthor._id,
      parentId: mainComment._id,
      mentionUserId: userA._id,
      body: `Reply #${r} to top comment: Cardamom is truly non-negotiable!`,
      likeCount: 0,
      createdAt: new Date(Date.now() - (10 - r) * 60 * 1000),
    });
  }

  console.log(`✅ Seeded 25 top-level comments and 6 replies on post ID: ${targetPost._id}`);
  console.log("\n✨ Comprehensive Feed Seeding completed successfully!");

  await mongoose.disconnect();
}

seedFeed().catch((err) => {
  console.error("Seeding error:", err);
  process.exit(1);
});
