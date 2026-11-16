import mongoose from "mongoose";
import dotenv from "dotenv";
import { User } from "../src/models/user.model.js";
import { Profile } from "../src/models/profile.model.js";
import { Match } from "../src/models/match.model.js";

dotenv.config();

async function check() {
  await mongoose.connect(process.env.MONGODB_URL, { dbName: "test" });
  const users = await User.find().select("fullName gender email").lean();
  console.log("Users count:", users.length, users);

  const profiles = await Profile.find().select("userId gender profileStatus isDiscoverable").lean();
  console.log("Profiles count:", profiles.length, profiles);

  const matches = await Match.find().lean();
  console.log("Matches count:", matches.length);

  await mongoose.disconnect();
}

check();
