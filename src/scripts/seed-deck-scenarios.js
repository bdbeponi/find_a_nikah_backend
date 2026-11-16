/**
 * Seed Script: Deck Scenarios & Persona Profiles
 * Creates the 6 specific testing personas required for full Marriage Tab validation:
 * (a) Fully filled member (all sections, 5 photos, premium, verified)
 * (b) Minimal member (name, 1 photo)
 * (c) Member with no photos
 * (d) Member with no height, no location
 * (e) Mutual like pair (Tariq & Maryam ready for match trigger)
 * (f) Blocked member (Layla blocked by User A, testing TARGET_UNAVAILABLE)
 */

import dotenv from "dotenv";
dotenv.config();

import mongoose from "mongoose";
import bcrypt from "bcrypt";
import connectDB from "../db/index.js";
import { User } from "../models/user.model.js";
import { Profile } from "../models/profile.model.js";
import { ProfilePhoto } from "../models/profilePhoto.model.js";
import { Like } from "../models/like.model.js";
import { Pass } from "../models/pass.model.js";
import { Match } from "../models/match.model.js";
import { Block } from "../models/block.model.js";
import { Subscription } from "../models/subscription.model.js";
import {
  ROLES,
  ACCOUNT_STATUS,
  PROFILE_STATUS,
  VISIBILITY,
} from "../constants.js";

const DEFAULT_PASSWORD = "user1234";

async function hashPassword(plain) {
  return await bcrypt.hash(plain, 10);
}

async function upsertUser(email, userData) {
  let user = await User.findOne({ email });
  const hashedPassword = await hashPassword(DEFAULT_PASSWORD);

  if (!user) {
    user = await User.create({
      email,
      password: hashedPassword,
      accountStatus: ACCOUNT_STATUS.ACTIVE,
      role: ROLES.MEMBER,
      isOnboardingComplete: true,
      onboardingStep: 12,
      ...userData,
    });
  } else {
    Object.assign(user, userData);
    user.accountStatus = ACCOUNT_STATUS.ACTIVE;
    user.isOnboardingComplete = true;
    await user.save();
  }
  return user;
}

async function upsertProfile(userId, profileData) {
  let profile = await Profile.findOne({ userId });
  if (!profile) {
    profile = await Profile.create({
      userId,
      profileStatus: PROFILE_STATUS.PUBLISHED,
      isPublished: true,
      isDiscoverable: true,
      ...profileData,
    });
  } else {
    Object.assign(profile, profileData);
    profile.profileStatus = PROFILE_STATUS.PUBLISHED;
    profile.isPublished = true;
    profile.isDiscoverable = true;
    await profile.save();
  }
  return profile;
}

async function seedDeckScenarios() {
  console.log("🌱 Starting Deck Scenarios Seeding...\n");
  await connectDB();

  // Find User A (standard male test viewer)
  const userA = await User.findOne({ email: "user@example.com" });
  if (!userA) {
    console.warn("⚠️ User A (user@example.com) not found. Run existing tests or check seed.");
  }
  const viewerId = userA?._id;

  // -------------------------------------------------------------
  // Persona (a): Fully Filled Member (Amina Al-Mansoor)
  // -------------------------------------------------------------
  console.log("Seeding Persona (a): Fully filled member...");
  const userPersonaA = await upsertUser("persona_a_full@example.com", {
    fullName: "Amina Al-Mansoor",
    gender: "female",
    isVerified: true,
    isPremium: true,
    verifiedAt: new Date(),
  });

  const photosA = [
    "/public/upload/persona_a_1.jpg",
    "/public/upload/persona_a_2.jpg",
    "/public/upload/persona_a_3.jpg",
    "/public/upload/persona_a_4.jpg",
    "/public/upload/persona_a_5.jpg",
  ];

  await ProfilePhoto.deleteMany({ userId: userPersonaA._id });
  for (let i = 0; i < photosA.length; i++) {
    await ProfilePhoto.create({
      userId: userPersonaA._id,
      url: photosA[i],
      isPrimary: i === 0,
      isApproved: true,
      visibility: VISIBILITY.PUBLIC,
    });
  }

  await upsertProfile(userPersonaA._id, {
    gender: "female",
    dateOfBirth: new Date("1999-05-15"), // ~27 yrs
    heightCm: 168,
    maritalStatus: "never_married",
    religion: "islam",
    faith: ["prays_on_time", "reciting_quran", "charity_work"],
    ethnicity: ["Bengali", "Arab"],
    nationality: ["Bangladesh"],
    grewUpIn: ["Bangladesh", "United Kingdom"],
    city: "Dhaka",
    country: "Bangladesh",
    location: { type: "Point", coordinates: [90.4125, 23.8103] },
    aboutMe: "Architect passionate about Islamic geometry, literature, and modest design.",
    educationLevel: "master",
    professionTitle: "Senior Architect",
    marriageIntentions: {
      involveFamily: "early",
      getToknowDuration: "3-4_months",
      marriageTimeline: "1-2_years",
    },
    religiousPractices: ["strictly_practising"],
    lifestyle: { halalFood: true, smoking: false, alcohol: false },
    aboutYou: {
      qualities: ["Compassion", "Integrity", "Kindness"],
      lookingFor: "A practicing Muslim who values faith, family, and lifelong learning.",
    },
    languages: ["Bengali", "English", "Arabic"],
    motherTongue: ["Bengali"],
    personalityTraits: ["Creative", "Thoughtful", "Organized", "Empathetic"],
    faceVerification: { isFaceVerified: true, verifiedAt: new Date() },
    interests: {
      cultural: ["Islamic Art", "Calligraphy", "Poetry"],
      foodDrinks: ["Specialty Coffee", "Mediterranean"],
      sports: ["Badminton", "Swimming"],
      fashion: ["Modest Elegance"],
      activities: ["Charity", "Book Clubs", "Gardening"],
    },
    images: photosA,
    completeness: 100,
  });

  // Ensure an active Subscription row exists for Persona A
  await Subscription.findOneAndUpdate(
    { userId: userPersonaA._id },
    {
      $set: {
        userId: userPersonaA._id,
        status: "active",
        endsAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
      },
    },
    { upsert: true }
  );

  // -------------------------------------------------------------
  // Persona (b): Minimal Member (Sara Minimal)
  // -------------------------------------------------------------
  console.log("Seeding Persona (b): Minimal member...");
  const userPersonaB = await upsertUser("persona_b_minimal@example.com", {
    fullName: "Sara Minimal",
    gender: "female",
    isVerified: false,
    isPremium: false,
  });

  const photosB = ["/public/upload/persona_b_1.jpg"];
  await ProfilePhoto.deleteMany({ userId: userPersonaB._id });
  await ProfilePhoto.create({
    userId: userPersonaB._id,
    url: photosB[0],
    isPrimary: true,
    isApproved: true,
    visibility: VISIBILITY.PUBLIC,
  });

  await upsertProfile(userPersonaB._id, {
    gender: "female",
    dateOfBirth: new Date("2003-02-10"), // ~23 yrs
    heightCm: 160,
    maritalStatus: "never_married",
    religion: "islam",
    faith: ["prays_on_time"],
    ethnicity: ["Bengali"],
    nationality: ["Bangladesh"],
    city: "Chittagong",
    country: "Bangladesh",
    location: { type: "Point", coordinates: [91.8325, 22.3569] },
    aboutMe: "Student looking for marriage.",
    images: photosB,
    completeness: 35,
  });

  // -------------------------------------------------------------
  // Persona (c): Member with No Photos (Fatima NoPhoto)
  // -------------------------------------------------------------
  console.log("Seeding Persona (c): Member with no photos...");
  const userPersonaC = await upsertUser("persona_c_nophoto@example.com", {
    fullName: "Fatima NoPhoto",
    gender: "female",
    isVerified: false,
    isPremium: false,
  });

  await ProfilePhoto.deleteMany({ userId: userPersonaC._id });
  await upsertProfile(userPersonaC._id, {
    gender: "female",
    dateOfBirth: new Date("2001-08-20"), // ~25 yrs
    heightCm: 163,
    maritalStatus: "never_married",
    religion: "islam",
    faith: ["prays_on_time"],
    ethnicity: ["Bengali"],
    nationality: ["Bangladesh"],
    city: "Sylhet",
    country: "Bangladesh",
    aboutMe: "Prefer sharing photos after initial family discussion.",
    images: [],
    completeness: 40,
  });

  // -------------------------------------------------------------
  // Persona (d): Member with No Height, No Location (Zainab)
  // -------------------------------------------------------------
  console.log("Seeding Persona (d): Member with no height and no location...");
  const userPersonaD = await upsertUser("persona_d_nohloc@example.com", {
    fullName: "Zainab NoLocationNoHeight",
    gender: "female",
    isVerified: false,
    isPremium: false,
  });

  const photosD = ["/public/upload/persona_d_1.jpg"];
  await ProfilePhoto.deleteMany({ userId: userPersonaD._id });
  await ProfilePhoto.create({
    userId: userPersonaD._id,
    url: photosD[0],
    isPrimary: true,
    isApproved: true,
    visibility: VISIBILITY.PUBLIC,
  });

  await upsertProfile(userPersonaD._id, {
    gender: "female",
    dateOfBirth: new Date("1998-11-05"), // ~28 yrs
    heightCm: null,
    location: null,
    city: null,
    maritalStatus: "never_married",
    religion: "islam",
    country: "Bangladesh",
    aboutMe: "Living abroad temporarily, height unmeasured.",
    images: photosD,
    completeness: 30,
  });

  // -------------------------------------------------------------
  // Persona (e): Mutual Like Pair (Tariq & Maryam)
  // -------------------------------------------------------------
  console.log("Seeding Persona (e): Mutual like pair ready for match test...");
  const userE1 = await upsertUser("persona_e1_male@example.com", {
    fullName: "Tariq Mutual",
    gender: "male",
    isVerified: true,
    isPremium: false,
  });

  const userE2 = await upsertUser("persona_e2_female@example.com", {
    fullName: "Maryam Mutual",
    gender: "female",
    isVerified: true,
    isPremium: false,
  });

  await upsertProfile(userE1._id, {
    gender: "male",
    dateOfBirth: new Date("1996-03-12"),
    heightCm: 178,
    maritalStatus: "never_married",
    religion: "islam",
    city: "Dhaka",
    country: "Bangladesh",
    images: ["/public/upload/persona_e1.jpg"],
    completeness: 60,
  });

  await upsertProfile(userE2._id, {
    gender: "female",
    dateOfBirth: new Date("1998-07-22"),
    heightCm: 165,
    maritalStatus: "never_married",
    religion: "islam",
    city: "Dhaka",
    country: "Bangladesh",
    images: ["/public/upload/persona_e2.jpg"],
    completeness: 60,
  });

  // Tariq has already liked Maryam with a pending like
  await Like.findOneAndUpdate(
    { fromUserId: userE1._id, toUserId: userE2._id },
    {
      $set: {
        fromUserId: userE1._id,
        toUserId: userE2._id,
        status: "pending",
        isComplement: true,
        complementText: "Assalamu Alaikum Maryam, would love to connect!",
      },
    },
    { upsert: true }
  );

  // Clear any reverse like or match so Maryam swiping Tariq triggers a fresh match
  await Like.deleteOne({ fromUserId: userE2._id, toUserId: userE1._id });
  await Match.deleteMany({ users: { $all: [userE1._id, userE2._id] } });

  // -------------------------------------------------------------
  // Persona (f): Blocked Member (Layla Blocked)
  // -------------------------------------------------------------
  console.log("Seeding Persona (f): Blocked member...");
  const userPersonaF = await upsertUser("persona_f_blocked@example.com", {
    fullName: "Layla Blocked",
    gender: "female",
    isVerified: false,
    isPremium: false,
  });

  await upsertProfile(userPersonaF._id, {
    gender: "female",
    dateOfBirth: new Date("1997-01-18"),
    heightCm: 162,
    maritalStatus: "never_married",
    religion: "islam",
    city: "Dhaka",
    country: "Bangladesh",
    images: ["/public/upload/persona_f_1.jpg"],
    completeness: 50,
  });

  // Create block record: User A has blocked Layla
  if (viewerId) {
    await Block.findOneAndUpdate(
      { blockerId: viewerId, blockedUserId: userPersonaF._id },
      { $set: { blockerId: viewerId, blockedUserId: userPersonaF._id, reason: "Testing blocked card exclusion" } },
      { upsert: true }
    );

    // Clean up any old likes or passes from User A on Personas A, B, C, D so they appear in deck
    const candidateIds = [userPersonaA._id, userPersonaB._id, userPersonaC._id, userPersonaD._id];
    await Like.deleteMany({ fromUserId: viewerId, toUserId: { $in: candidateIds } });
    await Pass.deleteMany({ passerId: viewerId, passedUserId: { $in: candidateIds } });
    await Match.deleteMany({ users: viewerId, users: { $in: candidateIds } });
  }

  console.log("\n========================================================");
  console.log("✅ Seed complete! All 6 personas created successfully:");
  console.log("   (a) Full Profile:   persona_a_full@example.com   (Password: user1234)");
  console.log("   (b) Minimal:        persona_b_minimal@example.com(Password: user1234)");
  console.log("   (c) No Photos:      persona_c_nophoto@example.com(Password: user1234)");
  console.log("   (d) No Height/Loc:  persona_d_nohloc@example.com (Password: user1234)");
  console.log("   (e) Mutual Pair:    persona_e1_male@example.com  (Liked Maryam)");
  console.log("                       persona_e2_female@example.com(Ready to like back)");
  console.log("   (f) Blocked:        persona_f_blocked@example.com(Blocked by User A)");
  console.log("========================================================\n");
}

seedDeckScenarios()
  .catch((err) => {
    console.error("❌ Seeding failed:", err);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
