import "../src/config/loadEnv.js";
import connectDB from "../src/db/index.js";
import { User } from "../src/models/user.model.js";
import bcrypt from "bcrypt";

await connectDB();
const hash = await bcrypt.hash("TestPass123!", 10);
await User.updateOne({ email: "user@gmail.com" }, { password: hash });
await User.updateOne({ email: "user@example.com" }, { password: hash });
console.log("✅ Both test users updated with password: TestPass123!");
process.exit(0);

