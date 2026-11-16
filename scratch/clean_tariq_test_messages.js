import dotenv from "dotenv";
dotenv.config();
import mongoose from "mongoose";
import { Message } from "../src/models/message.model.js";
import { Conversation } from "../src/models/conversation.model.js";
import { Like } from "../src/models/like.model.js";

async function clean() {
  await mongoose.connect(process.env.MONGODB_URL);
  const userAId = "6af4469dac7e106dffb18fc4";
  const tariqId = "6af81c84b412a16c8cad5e62";

  const msgs = await Message.find({
    $or: [
      { senderId: userAId, receiverId: tariqId },
      { senderId: tariqId, receiverId: userAId },
    ],
  });
  console.log(`Found ${msgs.length} messages between User A and Tariq:`);
  msgs.forEach((m) => console.log(` - ID: ${m._id}, Text: "${m.text}", Time: ${m.createdAt}`));

  const deletedMsgs = await Message.deleteMany({
    $or: [
      { senderId: userAId, receiverId: tariqId },
      { senderId: tariqId, receiverId: userAId },
    ],
  });
  console.log(`Deleted ${deletedMsgs.deletedCount} messages.`);

  const deletedConvos = await Conversation.deleteMany({
    participants: { $all: [userAId, tariqId] },
  });
  console.log(`Deleted ${deletedConvos.deletedCount} conversations.`);

  const deletedLikes = await Like.deleteMany({
    $or: [
      { fromUserId: userAId, toUserId: tariqId },
      { fromUserId: tariqId, toUserId: userAId },
    ],
  });
  console.log(`Deleted ${deletedLikes.deletedCount} like records.`);

  await mongoose.disconnect();
}

clean().catch(console.error);

