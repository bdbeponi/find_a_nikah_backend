import "../src/config/loadEnv.js";
import connectDB from "../src/db/index.js";
import { Profile } from "../src/models/profile.model.js";

await connectDB();
await Profile.updateMany(
  { userId: { $in: ["6af4469dac7e106dffb18fc4", "6af44cb2ac7e106dffb19077"] } },
  { $set: { profileStatus: "published", isDiscoverable: true } }
);
console.log("✅ Test profiles set to published and discoverable");
process.exit(0);

