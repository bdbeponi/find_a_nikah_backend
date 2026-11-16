# Find A Nikah - Chat Backend Round 3 Implementation & Mobile Guide

> **Audience:** Mobile (Flutter) App Team, Frontend Engineers, Integrators  
> **Date:** 2026-11-14  
> **Backend Status:** Live & Fully Verified (Port `5001`, `http://localhost:5001/api/v1`)  
> **Verification Suite:** `src/scripts/test-round3-chat.js` (37/37 passing), `src/scripts/test-message-suite.js` (33/33 passing), `src/scripts/test-marriage-tab.js` (55/55 passing).

---

## 0. Confirmation of Round 2 Open Items

All items raised from Round 2 have been verified and resolved:

| R2 § | Item | Status | Live Behaviour |
| :--- | :--- | :--- | :--- |
| **§1** | `GET /matches/unmatched` vs `?status=unmatched` | **FIXED** | Both routes return identical filtered rows with `status: "unmatched"`. |
| **§2** | Multi-socket presence flickering | **FIXED** | When a user disconnects one socket (e.g. phone while emulator remains), `isUserOnline(userId)` checks remaining sockets before emitting `presence` offline. Header will no longer flicker. |
| **§3** | Blocked user seeing blocker presence | **FIXED** | If User A blocks User B, User B receives `partner.isOnline: false` and `partner.lastActiveAt: null`. User A's `presence` events are never routed to User B. |
| **§4** | Exclude deleted-for-me rows from message list | **FIXED** | `GET /conversations/:id/messages` queries `deletedBy: { $ne: req.user._id }`. Deleted-for-me rows are completely excluded from database pagination. |
| **§5** | `POST /reports` key & `GET /messages/unread-count` | **FIXED** | Documented in `MESSAGE_AND_CHAT_API_SPEC.md` and verified in test suites. |

---

## 1. Chat State & Blocking Contract (`canMessage` & `blockedBy`) — P0

Every conversation object returned by:
- `GET /api/v1/conversations` (list)
- `GET /api/v1/conversations/:id` (details)
- `POST /api/v1/conversations/:userId` (open thread)

now includes:

```json
{
  "canMessage": false,
  "blockedBy": "them"
}
```

### Fields Definition
1. `canMessage` (`boolean`):
   - `true`: Conversation is active, unblocked, and eligible for messaging.
   - `false`: Either participant blocked the other, OR the match has ended (`status !== "active"`).
2. `blockedBy` (`"them" | "me" | null`):
   - `"them"`: The other member blocked the authenticated user.
   - `"me"`: The authenticated user blocked the other member.
   - `null`: Neither member blocked the other (e.g. normal chat or unmatch only).
3. **Presence suppression for `"them"`:**
   - When `blockedBy === "them"`, the `partner` object returns `isOnline: false` and `lastActiveAt: null`.
   - Real-time `presence` socket broadcasts from the blocker are suppressed and never delivered to the blocked user.

### Realtime Socket Event (`conversation:updated`)
When an **unmatch**, **block**, or **unblock** occurs, the backend immediately emits `conversation:updated` to both participants:

```javascript
socket.on("conversation:updated", ({ conversationId, canMessage, blockedBy }) => {
  // Mobile app: If current room == conversationId, instantly show or remove the "can't message" bar
  console.log("Conversation state changed:", { conversationId, canMessage, blockedBy });
});
```

---

## 2. Unmatch / Block / Unblock Behaviour Confirmations — P1

| Scenario | Server Behaviour & Contract |
| :--- | :--- |
| **Unmatch** (`DELETE /matches/:id`) | - Message sending immediately returns `403 "This match has ended"`.<br>- Conversation row updates to `canMessage: false, blockedBy: null`.<br>- Appears in `GET /matches/unmatched` and `GET /matches?status=unmatched` for both users.<br>- Emits `conversation:updated` to both participants. |
| **Block** (`POST /blocks/:userId`) | - Blocker's inbox list drops the conversation from `GET /conversations`.<br>- Blocked user retains the conversation in `GET /conversations` with `canMessage: false, blockedBy: "them"`.<br>- Blocker's `isOnline` is forced to `false` and `lastActiveAt` to `null`.<br>- Sends return `403 "You cannot message this member"`.<br>- Emits `conversation:updated` to both participants. |
| **Unblock** (`DELETE /blocks/:userId`) | - If the match is active, conversation restores `canMessage: true, blockedBy: null`.<br>- Message sending works again with chat history intact.<br>- Emits `conversation:updated` to both participants. |
| **Re-match after unmatch** | **Same conversation is reused (history kept).**<br>When reciprocal likes occur again, `ensureMatch` re-activates the existing match (`status: "active"`) and links to the existing `conversationId`. Previous chat history is preserved. |

---

## 3. Delete For Everyone — P1

The client can delete a message for both users within a 1-hour window:

### Endpoint
`DELETE /api/v1/messages/:id?scope=everyone` (or body `{ "scope": "everyone" }`)

### Rules & Responses
1. **Sender Only:** If a receiver attempts to delete for everyone, returns `403 "Only the sender can delete for everyone"`.
2. **1-Hour Window:** If `Date.now() - createdAt > 1 hour`, returns:
   ```json
   {
     "statusCode": 403,
     "success": false,
     "message": "Too late to delete for everyone",
     "code": "DELETE_WINDOW_EXPIRED"
   }
   ```
3. **Database Changes:** Sets `deletedForEveryone: true`, blanks `text: ""`, `attachmentUrl: null`.
4. **Conversation Preview:** If the deleted message was the latest message in the conversation, `lastMessagePreview` is automatically recalculated from the previous non-deleted message.
5. **Real-time Socket Event:** Emitted to **both** participants:
   ```javascript
   socket.on("message:deleted", ({ conversationId, messageId }) => {
     // Local store marks message as deleted or removes it from view
   });
   ```
6. **Payload in `GET .../messages`:** Message object contains `"deletedForEveryone": true`, `"text": ""` and populated `replyTo.deletedForEveryone: true`.

---

## 4. Active-Chat Limit & Slot Counters — P1

- **Limit Enforcement:**
  - Free users: Maximum **5** active (non-archived) chats.
  - Subscribed / Gold users: Maximum **10** active chats.
- When opening a new conversation (`POST /api/v1/conversations/:userId`) and the user has reached their limit, the backend returns **HTTP `409 Conflict`**:
  ```json
  {
    "statusCode": 409,
    "success": false,
    "message": "You can have 5 active chats. Archive one to start another.",
    "code": "CHAT_LIMIT",
    "limit": 5
  }
  ```
- **Exposing Chat Slots:** Both `GET /api/v1/me` and `GET /api/v1/conversations` return:
  ```json
  {
    "chatSlots": {
      "limit": 5,
      "used": 3
    }
  }
  ```
  *(Used reflects active, non-archived conversations)*.

---

## 5. Voice Messages — P2

Voice / Audio messages are fully supported via multipart upload or base fields:

### Endpoint
`POST /api/v1/conversations/:id/messages`

- **Content-Type:** `multipart/form-data`
- **Fields:**
  - `audio` (file): Audio recording file.
  - `durationSeconds`: Number (1 to 120 seconds).
  - `replyToId`: (Optional) Quoted message ID.
- **Constraints:**
  - Allowed MIME: `audio/aac`, `audio/mpeg`, `audio/mp4`, `audio/ogg`.
  - Max Size: 2 MB. Max Duration: 120 seconds.
  - Violations return `400 Bad Request`.
- **Response & Message Shape:**
  ```json
  {
    "messageType": "audio",
    "attachmentUrl": "http://localhost:5001/uploads/...",
    "durationSeconds": 45,
    "status": "sent"
  }
  ```
- **Conversation list:** Row receives `lastMessageType: "audio"`, allowing the mobile app to display a microphone icon.

---

## 6. Push Notifications Specification — P1

### 1. Firebase Cloud Messaging (FCM) Payload
```json
{
  "notification": {
    "title": "Amina",
    "body": "Salaam! Are you free to talk?"
  },
  "data": {
    "type": "message",
    "conversationId": "6af5623746ff650a1912952a",
    "senderId": "6af4469dac7e106dffb18fc4"
  }
}
```

### 2. Message Preview & Media Handling
- For images: `body: "Photo"`
- For audio: `body: "Voice message"`
- If receiver has turned off message preview (`settings.messagePreview === false`):
  `notification.body: "New message"` (sender's name remains in `notification.title`).

### 3. Suppression Conditions (No Push Sent)
- The conversation is muted (`isMuted: true`).
- The receiver disabled notifications (`settings.messageNotifications === false`).
- The receiver is currently active in the Socket.IO room for this conversation.

### 4. Device Token Reassignment
When a user logs in and registers a device token via `POST /api/v1/devices`:
- The backend automatically removes that device token from any previous user account on that phone (`Device.deleteMany({ token, userId: { $ne: req.user._id } })`), preventing multi-account notification leakage.

### 5. Future Push Types
The `data.type` field will support:
- `"message"`: Incoming chat message.
- `"match"`: New match made.
- `"compliment"`: Compliment received on deck.
- `"feed_comment"`: Comment on user's feed post.

---

## 7. Friends Conversations Architecture — P2

- **Recommended Design:** Unified endpoints with `conversation.type`.
- In `GET /api/v1/conversations?type=marriage|friend`:
  - Default: `"marriage"`.
  - Passing `?type=friend` queries friendship conversations.
- **Slot Limits:** Friend chats do **NOT** count against the 5/10 Marriage chat limit.

---

## 8. Chat Settings API — P2

User settings are persisted in MongoDB on the `User.settings` subdocument:

### Endpoints
- `GET /api/v1/me/settings`
- `PATCH /api/v1/me/settings`

### Payload
```json
{
  "messageNotifications": true,
  "messagePreview": true,
  "readReceipts": true,
  "showOnlineStatus": true,
  "allowMessagesFrom": "matches"
}
```

### Server Enforcement
1. `readReceipts: false`:
   - The server suppresses broadcasting `message:seen` to the message sender.
2. `showOnlineStatus: false`:
   - Other users receive `isOnline: false` and `lastActiveAt: null` in `partner`.
   - Real-time `presence` socket broadcasts are suppressed.

---

## 9. Contract Additions — P2

1. **Unified Status Field:** Every message in `listMessages`, `getMessageById`, and `sendMessage` includes:
   ```json
   { "status": "sent" | "delivered" | "seen" }
   ```
   alongside `isDelivered` and `isSeen`.
2. **`lastMessageType`:** Every conversation row includes:
   ```json
   { "lastMessageType": "text" | "image" | "audio" }
   ```
3. **`lastMessageSender`:** Consistently formatted as a String ObjectId.
4. **Partner ID Flexible Lookup:**
   `GET /api/v1/conversations/:id` accepts either the `conversationId` OR the partner's `userId`. If called immediately after `POST /conversations/:userId` with an empty thread, it succeeds with `200 OK` (no `404`).

---

## 10. In-Inbox & In-Thread Search — P2

1. **Inbox Search:**
   `GET /api/v1/conversations?q=amina`
   Performs case-insensitive regex search against matched partners' full names.
2. **In-Thread Message Search:**
   `GET /api/v1/conversations/:id/messages?q=meeting`
   Filters message text within the thread using regex.

---

## 11. Socket.IO Complete Event Protocol & Errors — P1

### Handshake & Token Expiry
When connecting to `http://localhost:5001`:
```javascript
const socket = io("http://localhost:5001", {
  auth: { token: accessToken },
  transports: ["websocket"]
});

socket.on("connect_error", (err) => {
  if (err.data?.code === "TOKEN_EXPIRED") {
    // Trigger token refresh flow and reconnect
  }
});
```

### Event Payload Dictionary

| Event Name | Direction | Payload Structure |
| :--- | :--- | :--- |
| `conversation:join` | Client &rarr; Server | `{ conversationId: string }` |
| `conversation:leave` | Client &rarr; Server | `{ conversationId: string }` |
| `message:send` | Client &rarr; Server | `{ conversationId: string, text?: string, replyToId?: string }` |
| `message:new` | Server &rarr; Recipient | Full `IMessage` object |
| `message:sent` | Server &rarr; Sender Sessions | Full `IMessage` object for multi-device sync |
| `message:delivered` | Server &rarr; Sender | `{ conversationId: string, messageIds: string[], messageId: string, by: string, at: string }` |
| `message:seen` | Server &rarr; Sender | `{ conversationId: string, messageIds: string[], messageId: string, by: string, at: string }` |
| `message:deleted` | Server &rarr; Both | `{ conversationId: string, messageId: string }` |
| `conversation:updated`| Server &rarr; Both | `{ conversationId: string, canMessage: boolean, blockedBy: "them" \| "me" \| null }` |
| `typing` | Bidirectional | `{ conversationId: string, from: string }` |
| `stop_typing` | Bidirectional | `{ conversationId: string, from: string }` |
| `presence` | Server &rarr; Client | `{ userId: string, online: boolean, lastActiveAt: string \| null }` |

---

## 12. Verification & Automated Test Suites

All functionality is guarded by automated test scripts:
- `node src/scripts/test-round3-chat.js`: **37 Passed, 0 Failed**
- `node src/scripts/test-message-suite.js`: **33 Passed, 0 Failed**
- `node src/scripts/test-marriage-tab.js`: **55 Passed, 0 Failed**

