# Find A Nikah - Message & Chat API Implementation Specification

> **Target Audience:** Frontend Developers, Mobile App Engineers (React Native / Flutter / Web), Backend Agents, and Integrators.  
> **Status:** Fully Tested & Verified in Production Backend (Port `5001`).  
> **Test Suite:** `src/scripts/test-message-suite.js` (43/43 tests passing).

---

## 1. System Overview & Architecture

The chat system is built on **Node.js/Express** and **Socket.IO** with **MongoDB/Mongoose**. It supports:
- Direct 1-on-1 conversations between matched/entitled profiles.
- Message status lifecycle: **Sent &rarr; Delivered &rarr; Seen/Read**.
- Per-user conversation archiving (archiving an inbox thread on User A's side does not hide it for User B).
- Sender/Receiver side message deletion (deleting for myself blanks text for me without deleting for the recipient).
- Real-time instant messaging, typing indicators, room management, and push notification triggers.

### Base URLs
- **REST API Base URL:** `http://localhost:5001/api/v1` *(or production host `/api/v1`)*
- **Socket.IO URL:** `http://localhost:5001` *(transports: `["websocket"]`)*

### Authentication
Every HTTP request and Socket.IO connection must provide a valid JWT access token:
- **HTTP Header:** `Authorization: Bearer <access_token>`
- **Socket.IO Handshake:** `auth: { token: "<access_token>" }`

---

## 2. Data Models & Status Definitions

### Message Lifecycle States

| State | DB Properties | UI Indicator Example | Description |
| :--- | :--- | :--- | :--- |
| **Sent** | `isDelivered: false`, `isSeen: false`, `isRead: false` | Single grey tick (✓) | Message is saved in DB; recipient has not yet received it. |
| **Delivered** | `isDelivered: true`, `deliveredAt: <Date>` | Double grey ticks (✓✓) | Message reached recipient's device/client (or receiver is online). |
| **Seen / Read** | `isSeen: true`, `isRead: true`, `seenAt: <Date>`, `readAt: <Date>` | Double blue ticks (✓✓) | Recipient opened the thread or viewed the message. |

> **Auto-Delivery Feature:** If the message receiver is currently online on Socket.IO when a message is sent, `isDelivered` is automatically initialized to `true` with `deliveredAt: new Date()`.

### Message Schema Attributes
```typescript
interface IMessage {
  _id: string;                      // ObjectId
  conversationId: string;           // ObjectId reference to Conversation
  senderId: string;                 // ObjectId of sender
  receiverId: string;               // ObjectId of recipient
  messageType: "text" | "image" | "audio" | "system"; // Type of message
  text?: string;                    // Max 5000 chars (empty if deleted for current user or everyone)
  attachmentUrl?: string;           // File URL if image/audio message
  attachmentStorageKey?: string;    // Local disk filename
  durationSeconds?: number | null;  // For audio messages (1 to 120 seconds)
  replyToId?: string;               // ObjectId of message being quoted/replied to
  replyTo?: {                       // Populated quoted message summary
    _id: string;
    senderId: string;
    messageType: "text" | "image" | "audio";
    text?: string;
    attachmentUrl?: string | null;
    durationSeconds?: number | null;
    deletedForMe?: boolean;
    deletedForEveryone?: boolean;
  } | null;
  status: "sent" | "delivered" | "seen"; // Unified delivery status enum
  isDelivered: boolean;             // Delivery state
  deliveredAt?: string | null;      // ISO Date
  isRead: boolean;                  // Read state
  readAt?: string | null;           // ISO Date
  isSeen: boolean;                  // Seen state (synced with isRead)
  seenAt?: string | null;           // ISO Date (synced with readAt)
  deletedBy?: string[];             // Array of UserIds who deleted for themselves
  deletedForMe?: boolean;           // True if caller deleted this message
  deletedForEveryone?: boolean;     // True if sender recalled/deleted for everyone within 1 hour
  createdAt: string;                // ISO Date
  updatedAt: string;                // ISO Date
}
```

### Conversation Schema Attributes
```typescript
interface IConversation {
  _id: string;                      // ObjectId
  participants: IUser[];            // [UserA, UserB] populated with fullName, isVerified, gender, photoUrl
  matchId?: string;                 // ObjectId reference to Match
  lastMessageAt: string;            // ISO Date of latest message
  lastMessagePreview: string;       // Short preview text (max 120 chars)
  lastMessageSender: string;        // ObjectId of sender of last message
  lastMessageType: "text" | "image" | "audio"; // For chat list icons
  canMessage: boolean;              // False if match ended or either user blocked the other
  blockedBy: "them" | "me" | null;  // Block direction: "them" = peer blocked caller, "me" = caller blocked peer, null = unblocked
  unread: Record<string, number>;   // Map of unread count per userId { "<userId>": 2 }
  unreadCount?: number;             // Unread count calculated for current authenticated user
  archivedBy: string[];             // Array of UserIds who archived this thread
  isArchived?: boolean;             // True if authenticated user archived this conversation
  mutedBy?: {                       // Array of users who muted this thread
    userId: string;
    until?: string | null;
  }[];
  isMuted?: boolean;                // True if authenticated user muted this conversation
  partner?: {                       // Enriched partner summary
    _id: string;
    fullName: string;
    isVerified: boolean;
    gender: string;
    photoUrl?: string | null;
    isOnline?: boolean;             // Real-time online status (hidden as false if partner blocked caller or hid status)
    lastActiveAt?: string | null;   // Timestamp of last activity (hidden as null if partner blocked caller or hid status)
  };
  createdAt: string;
  updatedAt: string;
}
```

---

## 3. Complete REST API Specification

### 3.1. Send Message

Send a message in a conversation. Accepts text or image (file upload).

#### Method 1: Using Conversation Path
- **Method:** `POST`
- **URL:** `/api/v1/conversations/:id/messages`
- **Headers:**
  - `Authorization: Bearer <token>`
  - `Content-Type: application/json` (or `multipart/form-data` if uploading file `image`)
- **Body (JSON):**
```json
{
  "text": "Salam Alaikum! How are you?",
  "replyToId": "6af42f615b5425f72fb3a7e0" // Optional: ID of message to quote/reply to
}
```

#### Method 2: Direct Messages Endpoint
- **Method:** `POST`
- **URL:** `/api/v1/messages`
- **Body (JSON):**
```json
{
  "conversationId": "6af42f605b5425f72fb3a7dd",
  "text": "Salam Alaikum! How are you?",
  "replyToId": "6af42f615b5425f72fb3a7e0" // Optional
}
```

#### Success Response `(201 Created)`:
```json
{
  "statusCode": 201,
  "data": {
    "_id": "6af42f615b5425f72fb3a7e5",
    "conversationId": "6af42f605b5425f72fb3a7dd",
    "senderId": "6ae82b0a8356caef2b1a0d37",
    "receiverId": "6ae82ae28356caef2b1a0d0e",
    "messageType": "text",
    "text": "Salam Alaikum! How are you?",
    "replyToId": "6af42f615b5425f72fb3a7e0",
    "replyTo": {
      "_id": "6af42f615b5425f72fb3a7e0",
      "senderId": "6ae82ae28356caef2b1a0d0e",
      "messageType": "text",
      "text": "Hello there",
      "attachmentUrl": null,
      "deletedForMe": false
    },
    "isDelivered": false,
    "deliveredAt": null,
    "isRead": false,
    "readAt": null,
    "isSeen": false,
    "seenAt": null,
    "deletedBy": [],
    "createdAt": "2026-11-11T09:03:07.412Z",
    "updatedAt": "2026-11-11T09:03:07.412Z"
  },
  "message": "Sent",
  "success": true
}
```

---

### 3.2. Get Messages (with Cursor Pagination)

Fetch messages for a conversation, ordered descending (newest first).

- **Method:** `GET`
- **URL:** `/api/v1/conversations/:id/messages`  
  *(Alternative query: `/api/v1/messages?conversationId=:id`)*
- **Query Parameters:**
  - `limit` *(optional, default 30, max 100)*: Number of messages to return.
  - `before` *(optional, ObjectId)*: Message ID cursor for scrolling up / loading earlier history.
- **Example Request:**
  `GET /api/v1/conversations/6af42f605b5425f72fb3a7dd/messages?limit=20&before=6af42f615b5425f72fb3a7e5`

#### Success Response `(200 OK)`:
```json
{
  "statusCode": 200,
  "data": {
    "messages": [
      {
        "_id": "6af42f615b5425f72fb3a7e5",
        "conversationId": "6af42f605b5425f72fb3a7dd",
        "senderId": "6ae82b0a8356caef2b1a0d37",
        "receiverId": "6ae82ae28356caef2b1a0d0e",
        "messageType": "text",
        "text": "Salam Alaikum! How are you?",
        "isDelivered": true,
        "deliveredAt": "2026-11-11T09:03:07.500Z",
        "isRead": true,
        "readAt": "2026-11-11T09:03:07.600Z",
        "isSeen": true,
        "seenAt": "2026-11-11T09:03:07.600Z",
        "deletedForMe": false,
        "createdAt": "2026-11-11T09:03:07.412Z"
      }
    ],
    "hasMore": false,
    "nextCursor": null
  },
  "message": "Messages",
  "success": true
}
```

---

### 3.3. Get Single Message Details

Retrieve an individual message by its ID.

- **Method:** `GET`
- **URL:** `/api/v1/messages/:id`
- **Headers:** `Authorization: Bearer <token>`

#### Success Response `(200 OK)`:
```json
{
  "statusCode": 200,
  "data": {
    "_id": "6af42f615b5425f72fb3a7e5",
    "conversationId": "6af42f605b5425f72fb3a7dd",
    "senderId": "6ae82b0a8356caef2b1a0d37",
    "receiverId": "6ae82ae28356caef2b1a0d0e",
    "messageType": "text",
    "text": "Salam Alaikum! How are you?",
    "isDelivered": true,
    "deliveredAt": "2026-11-11T09:03:07.500Z",
    "isRead": true,
    "readAt": "2026-11-11T09:03:07.600Z",
    "isSeen": true,
    "seenAt": "2026-11-11T09:03:07.600Z",
    "deletedForMe": false,
    "createdAt": "2026-11-11T09:03:07.412Z"
  },
  "message": "Message details",
  "success": true
}
```

---

### 3.4. Mark as Delivered

Called by recipient client upon receiving or syncing messages.

#### Option A: Conversation-Level Delivery
Marks all received messages in the thread as delivered.
- **Method:** `PATCH`
- **URL:** `/api/v1/conversations/:id/delivered`
- **Response `(200 OK)`:**
```json
{
  "statusCode": 200,
  "data": {
    "marked": 2,
    "deliveredAt": "2026-11-11T09:03:07.500Z"
  },
  "message": "Marked as delivered",
  "success": true
}
```

#### Option B: Single Message Delivery
Marks a specific message as delivered.
- **Method:** `PATCH`
- **URL:** `/api/v1/messages/:id/delivered`
- **Response `(200 OK)`:**
```json
{
  "statusCode": 200,
  "data": {
    "messageId": "6af42f615b5425f72fb3a7e5",
    "isDelivered": true,
    "deliveredAt": "2026-11-11T09:03:07.500Z"
  },
  "message": "Message marked as delivered",
  "success": true
}
```

---

### 3.5. Mark as Seen / Read

Marks received message(s) as seen/read, sets `isRead: true`, `isSeen: true`, updates timestamps, and clears conversation unread counter for current user.

#### Option A: Conversation-Level Seen/Read
- **Method:** `PATCH`
- **URL:** `/api/v1/conversations/:id/seen`  
  *(Alias `/api/v1/conversations/:id/read` is also supported)*
- **Response `(200 OK)`:**
```json
{
  "statusCode": 200,
  "data": {
    "marked": 2,
    "readAt": "2026-11-11T09:03:07.600Z",
    "seenAt": "2026-11-11T09:03:07.600Z"
  },
  "message": "Marked as read/seen",
  "success": true
}
```

#### Option B: Single Message Seen/Read
- **Method:** `PATCH`
- **URL:** `/api/v1/messages/:id/seen`  
  *(Alias `/api/v1/messages/:id/read` is also supported)*
- **Response `(200 OK)`:**
```json
{
  "statusCode": 200,
  "data": {
    "messageId": "6af42f615b5425f72fb3a7e5",
    "isRead": true,
    "isSeen": true,
    "readAt": "2026-11-11T09:03:07.600Z",
    "seenAt": "2026-11-11T09:03:07.600Z"
  },
  "message": "Message marked as read/seen",
  "success": true
}
```

---

### 3.6. Archive & Unarchive Conversation

Archiving is individual per user (affecting only the caller's inbox).

- **Method:** `PATCH`
- **URL:** `/api/v1/conversations/:id/archive`
- **To Archive:**
  ```json
  { "archived": true }
  ```
  **Response `(200 OK)`:**
  ```json
  {
    "statusCode": 200,
    "data": null,
    "message": "Archived",
    "success": true
  }
  ```
- **To Restore / Unarchive:**
  ```json
  { "archived": false }
  ```
  **Response `(200 OK)`:**
  ```json
  {
    "statusCode": 200,
    "data": null,
    "message": "Restored",
    "success": true
  }
  ```

> **Automatic Unarchive on New Message:** When a new message arrives in an archived thread, the thread is automatically unarchived for the recipient so they never miss new activity.

---

### 3.7. List Conversations (Active & Archived)

Retrieve user's conversation threads with enriched partner profile details and unread badges.

- **Method:** `GET`
- **URL:** `/api/v1/conversations`
- **Query Parameters:**
  - `archived`: Set `archived=true` to retrieve archived threads. Omit (or `archived=false`) for active inbox.
  - `page`: Page number (default: 1).
  - `limit`: Items per page (default: 20).
- **Example Request:**
  `GET /api/v1/conversations?archived=false&page=1&limit=20`

#### Success Response `(200 OK)`:
```json
{
  "statusCode": 200,
  "data": {
    "conversations": [
      {
        "_id": "6af42f605b5425f72fb3a7dd",
        "lastMessageAt": "2026-11-11T09:03:07.412Z",
        "lastMessagePreview": "Salam Alaikum! How are you?",
        "lastMessageSender": "6ae82b0a8356caef2b1a0d37",
        "unreadCount": 0,
        "isArchived": false,
        "partner": {
          "_id": "6ae82b0a8356caef2b1a0d37",
          "fullName": "Amina Khan",
          "gender": "female",
          "isVerified": true,
          "photoUrl": "http://localhost:5001/public/upload/amina.jpg"
        }
      }
    ],
    "pagination": {
      "page": 1,
      "limit": 20,
      "totalCount": 1,
      "totalPages": 1
    }
  },
  "message": "Your conversations",
  "success": true
}
```

---

### 3.8. Get Conversation Details

Fetch full conversation info for a single conversation ID.

- **Method:** `GET`
- **URL:** `/api/v1/conversations/:id`
- **Response `(200 OK)`:**
```json
{
  "statusCode": 200,
  "data": {
    "_id": "6af42f605b5425f72fb3a7dd",
    "participants": [ ... ],
    "unreadCount": 0,
    "isArchived": false,
    "partner": {
      "_id": "6ae82b0a8356caef2b1a0d37",
      "fullName": "Amina Khan",
      "isVerified": true,
      "gender": "female",
      "photoUrl": "http://localhost:5001/public/upload/amina.jpg"
    }
  },
  "message": "Conversation details",
  "success": true
}
```

---

### 3.9. Open / Retrieve Conversation by Target User ID

Opens a conversation with target user or retrieves existing thread.

- **Method:** `POST`
- **URL:** `/api/v1/conversations/:userId`
- **URL Param:** `userId` - Target user's MongoDB `_id`.
- **Response `(200 OK` or `201 Created)`:**
```json
{
  "statusCode": 200,
  "data": {
    "_id": "6af42f605b5425f72fb3a7dd",
    "participants": [
      "6ae82ae28356caef2b1a0d0e",
      "6ae82b0a8356caef2b1a0d37"
    ]
  },
  "message": "Conversation",
  "success": true
}
```

---

### 3.10. Total Unread Messages Badge Count

Used for bottom tab bar or app badge icon.

- **Method:** `GET`
- **URL:** `/api/v1/messages/unread-count`
- **Response `(200 OK)`:**
```json
{
  "statusCode": 200,
  "data": {
    "count": 3
  },
  "message": "Unread messages",
  "success": true
}
```

---

### 3.11. Delete Message (For Me)

Soft-deletes a message for the calling user. The text is blanked and flagged `deletedForMe: true` in the caller's thread, while the other participant retains their copy.

- **Method:** `DELETE`
- **URL:** `/api/v1/messages/:id`
- **Response `(200 OK)`:**
```json
{
  "statusCode": 200,
  "data": null,
  "message": "Removed from your view",
  "success": true
}
```

---

### 3.12. Mute / Unmute Conversation

Mutes notifications from a conversation for the authenticated user without affecting the other participant. Unread counts still increment, but push and in-app alerts are suppressed.

- **Method:** `PATCH`
- **URL:** `/api/v1/conversations/:id/mute`
- **Body (JSON):**
```json
{
  "muted": true,
  "until": "2026-11-20T00:00:00.000Z" // Optional: temporary mute expiration. Omit for indefinite.
}
```
- **Response `(200 OK)`:**
```json
{
  "statusCode": 200,
  "data": {
    "isMuted": true,
    "mutedUntil": "2026-11-20T00:00:00.000Z"
  },
  "message": "Conversation muted",
  "success": true
}
```
*(To unmute, send `{"muted": false}`)*

---

### 3.13. Clear Chat (Delete All Messages For Me)

Soft-deletes all messages currently in the conversation for the caller only. Partner's chat history remains intact.

- **Method:** `DELETE`
- **URL:** `/api/v1/conversations/:id/messages`
- **Response `(200 OK)`:**
```json
{
  "statusCode": 200,
  "data": {
    "clearedCount": 15
  },
  "message": "Chat history cleared",
  "success": true
}
```

---

### 3.14. Register / Unregister Device FCM Push Token

Associates an FCM push token with the logged-in user account. Tokens are unique per device.

#### Register Device Token
- **Method:** `POST`
- **URL:** `/api/v1/devices`
- **Body (JSON):**
```json
{
  "token": "fcm_token_string_here",
  "platform": "android" // "android" | "ios" | "web"
}
```
- **Response `(200 OK)`:**
```json
{
  "statusCode": 200,
  "data": {
    "_id": "6af58e0a...",
    "userId": "6ae82b0a...",
    "token": "fcm_token_string_here",
    "platform": "android",
    "lastActiveAt": "2026-11-12T10:00:00.000Z"
  },
  "message": "Device token registered",
  "success": true
}
```

#### Unregister Device Token (On Logout)
- **Method:** `DELETE`
- **URL:** `/api/v1/devices/:token`
- **Response `(200 OK)`:**
```json
{
  "statusCode": 200,
  "data": null,
  "message": "Device token removed",
  "success": true
}
```

---

### 3.15. User Reports (Key Aliases & Supported Reasons)

Submit user reports with flexible key aliases (`reportedUserId`, `targetUserId`, `userId`).

- **Method:** `POST`
- **URL:** `/api/v1/reports`
- **Body (JSON):**
```json
{
  "reportedUserId": "6ae82ae28356caef2b1a0d0e", // or "targetUserId"
  "reason": "inappropriate_content",
  "description": "User posted offensive content" // optional
}
```
- **Supported `reason` values:**
  - `harassment`
  - `inappropriate_content`
  - `inappropriate_photo`
  - `fake_profile`
  - `spam`
  - `underage`
  - `already_married`
  - `other`

---

### 3.16. Blocks List Shape

Returns blocked users with populated profile data.

- **Method:** `GET`
- **URL:** `/api/v1/blocks`
- **Response `(200 OK)`:**
```json
{
  "statusCode": 200,
  "data": {
    "blocks": [
      {
        "_id": "6af57a...",
        "blockedUserId": {
          "_id": "6ae82ae28356caef2b1a0d0e",
          "fullName": "Jane Doe",
          "gender": "female",
          "isVerified": true,
          "photoUrl": "http://localhost:5001/uploads/photo.jpg"
        },
        "blockedUser": { /* Enriched alias */ },
        "createdAt": "2026-11-12T08:00:00.000Z"
      }
    ],
    "pagination": {
      "currentPage": 1,
      "limit": 20,
      "totalPages": 1,
      "totalCount": 1,
      "hasNext": false,
      "hasPrev": false
    }
  },
  "message": "Blocked users",
  "success": true
}
```

---

### 3.17. Unmatched Matches Endpoint

Retrieve list of past/unmatched relationships.

- **Method:** `GET`
- **URL:** `/api/v1/matches/unmatched` *(or `/api/v1/matches?status=unmatched`)*
- **Response `(200 OK)`:**
```json
{
  "statusCode": 200,
  "data": {
    "matches": [],
    "pagination": { "currentPage": 1, "totalPages": 0, "totalCount": 0, "hasNext": false, "hasPrev": false }
  },
  "message": "Matches fetched",
  "success": true
}
```

---

### 3.18. Matched Partner Public Profile View

Matched partners can view full profile details regardless of moderation/pending state.

- **Method:** `GET`
- **URL:** `/api/v1/profiles/:partnerUserId`
- **Response `(200 OK)`:** Returns public profile object.

---

---

## 4. Real-time Socket.IO Protocol

### Connection Initialization

```javascript
import { io } from "socket.io-client";

const socket = io("http://localhost:5001", {
  auth: {
    token: userAccessToken, // JWT Access Token
  },
  transports: ["websocket"],
});

socket.on("connect", () => {
  console.log("Connected to Realtime Chat Socket");
});
```

---

### Real-time Events Matrix

#### 1. Join / Leave Conversation Room
- **Join Room:**
  ```javascript
  socket.emit("conversation:join", { conversationId: "6af42f605b5425f72fb3a7dd" }, (ack) => {
    // ack: { success: true }
  });
  ```
- **Leave Room:**
  ```javascript
  socket.emit("conversation:leave", { conversationId: "6af42f605b5425f72fb3a7dd" }, (ack) => {
    // ack: { success: true }
  });
  ```

#### 2. Real-time Message Send
- **Emit:** `message:send` *(or `send_message`)*
  ```javascript
  socket.emit(
    "message:send",
    {
      conversationId: "6af42f605b5425f72fb3a7dd",
      text: "Salam! Are you free to talk?",
      replyToId: "6af42f615b5425f72fb3a7e0" // Optional quoted message ID
    },
    (ack) => {
      if (ack.success) {
        console.log("Message sent successfully:", ack.message);
      }
    }
  );
  ```

#### 3. Real-time Message Receive (Receiver Only)
- **Listen:** `message:new`
  ```javascript
  socket.on("message:new", (message) => {
    console.log("New message incoming:", message);
    // message contains: _id, text, senderId, receiverId, replyTo, createdAt, etc.
    // 1. Append message to chat state
    // 2. Automatically acknowledge delivery if conversation is open:
    socket.emit("message:delivered", { messageId: message._id });
  });
  ```

#### 4. Cross-Device Synchronization (Sender's Other Devices)
- **Listen:** `message:sent`
  ```javascript
  socket.on("message:sent", (message) => {
    // Emitted to the sender's OTHER open devices/tabs (not the one that sent it)
    console.log("Message sent from another session:", message);
  });
  ```

#### 5. Delivered Receipt (Sent to Sender Only)
- **Emit (Recipient tells server):**
  ```javascript
  // By single message:
  socket.emit("message:delivered", { messageId: "6af42f615b5425f72fb3a7e5" }, (ack) => {});
  // OR by entire conversation:
  socket.emit("message:delivered", { conversationId: "6af42f605b5425f72fb3a7dd" }, (ack) => {});
  ```
- **Listen (Sender receives update):**
  ```javascript
  socket.on("message:delivered", (receipt) => {
    // receipt: {
    //   conversationId: "...",
    //   messageIds: ["..."],
    //   messageId: "...",
    //   by: "<userId who received it>",
    //   at: "<ISO timestamp>"
    // }
    console.log("Message(s) delivered:", receipt.messageIds);
    // Update matching local message status to double grey ticks (✓✓)
  });
  ```

#### 6. Seen / Read Receipt (Sent to Sender Only)
- **Emit (Recipient viewed message):**
  ```javascript
  // By single message:
  socket.emit("message:seen", { messageId: "6af42f615b5425f72fb3a7e5" }, (ack) => {});
  // OR by conversation:
  socket.emit("message:seen", { conversationId: "6af42f605b5425f72fb3a7dd" }, (ack) => {});
  ```
- **Listen (Sender receives update):**
  ```javascript
  socket.on("message:seen", (receipt) => {
    // receipt: {
    //   conversationId: "...",
    //   messageIds: ["..."],
    //   messageId: "...",
    //   by: "<userId who viewed it>",
    //   at: "<ISO timestamp>"
    // }
    console.log("Message(s) seen by partner:", receipt.messageIds);
    // Update matching local message status to double blue ticks (✓✓)
  });
  ```

#### 7. Typing Indicators (Relayed to Partner Only)
- **Emit Start Typing:**
  ```javascript
  socket.emit("typing", { conversationId: "6af42f605b5425f72fb3a7dd" }, (ack) => {
    // ack: { success: true }
  });
  ```
- **Emit Stop Typing:**
  ```javascript
  socket.emit("stop_typing", { conversationId: "6af42f605b5425f72fb3a7dd" }, (ack) => {
    // ack: { success: true }
  });
  ```
- **Listen:**
  ```javascript
  socket.on("typing", ({ conversationId, from }) => {
    // Show 'Typing...' indicator in header
  });
  socket.on("stop_typing", ({ conversationId, from }) => {
    // Hide 'Typing...' indicator
  });
  ```

#### 8. User Presence / Online Status
- **Listen:** `presence`
  ```javascript
  socket.on("presence", ({ userId, online, lastActiveAt }) => {
    console.log(`User ${userId} is now ${online ? "online" : "offline"}`);
    // Update partner status indicator and lastActiveAt in UI
  });
  ```
  *(Note: Presence is automatically suppressed/hidden if the partner has blocked the user or set `showOnlineStatus: false`)*

#### 9. Conversation State Changes (Unmatch, Block, Unblock)
- **Listen:** `conversation:updated`
  ```javascript
  socket.on("conversation:updated", ({ conversationId, canMessage, blockedBy }) => {
    // conversationId: "6af42f605b5425f72fb3a7dd"
    // canMessage: false
    // blockedBy: "them" | "me" | null
    console.log(`Conversation ${conversationId} updated: canMessage=${canMessage}, blockedBy=${blockedBy}`);
    // Mobile client: If chat room is open, immediately swap composer with "You can't message X" bar
  });
  ```

#### 10. Real-time Message Deleted for Everyone
- **Listen:** `message:deleted`
  ```javascript
  socket.on("message:deleted", ({ conversationId, messageId }) => {
    console.log(`Message ${messageId} in conversation ${conversationId} was deleted for everyone`);
    // Mobile client: Instantly blank the message body or hide it in the local list
  });
  ```

#### 11. Socket Authentication & Token Expiration Handling
- If a client attempts to connect with an expired or invalid JWT token:
  ```javascript
  socket.on("connect_error", (err) => {
    console.error("Socket connection error:", err.message);
    if (err.data && err.data.code === "TOKEN_EXPIRED") {
      // 1. Intercept refresh token endpoint: POST /api/v1/auth/refresh-token
      // 2. Update socket.auth.token = newAccessToken
      // 3. socket.connect();
    }
  });
  ```

---

## 5. Client Implementation Best Practices

### A. Message Status Icon Logic (WhatsApp-Style)
```javascript
export const renderMessageStatusIcon = (message, currentUserId) => {
  // Only show status icons for messages sent by the logged-in user
  if (message.senderId !== currentUserId) return null;

  if (message.isSeen || message.isRead) {
    return <DoubleCheckmarkIcon color="#25D366" />; // Green or Blue double check
  }

  if (message.isDelivered) {
    return <DoubleCheckmarkIcon color="#8E8E93" />; // Grey double check
  }

  return <SingleCheckmarkIcon color="#8E8E93" />;   // Single grey check
};
```

### B. Chat Screen Lifecycle Flow
1. **On Screen Open:**
   - Call `GET /api/v1/conversations/:id/messages?limit=30` to load messages.
   - Emit `socket.emit("conversation:join", { conversationId })`.
   - Call `PATCH /api/v1/conversations/:id/seen` to mark unread messages as read.
   - Emit `socket.emit("message:seen", { conversationId })` for realtime update.
2. **On New Message Incoming via Socket (`message:new`):**
   - If the active screen is currently this conversation, immediately emit `message:seen` and `message:delivered`.
   - If user is in another screen, immediately emit `message:delivered` (so sender gets double grey check).
3. **On Screen Exit:**
   - Emit `socket.emit("conversation:leave", { conversationId })`.

---

## 6. Verification & Automated Test Suite

A complete verification test suite is provided in the repository:
- **File:** `src/scripts/test-message-suite.js`
- **Execution Command:**
  ```bash
  node src/scripts/test-message-suite.js
  ```
- **Tested & Verified Cases:**
  1. `POST /api/v1/conversations/:id/messages` (Send Message)
  2. `POST /api/v1/messages` (Direct Send Alternative)
  3. `GET /api/v1/conversations/:id/messages` (Cursor Pagination)
  4. `GET /api/v1/messages?conversationId=:id` (Query Message List)
  5. `GET /api/v1/messages/:id` (Get Single Message Details)
  6. `GET /api/v1/messages/unread-count` (Badge Counter)
  7. `PATCH /api/v1/messages/:id/delivered` (Single Message Delivery Receipt)
  8. `PATCH /api/v1/conversations/:id/delivered` (Conversation Delivery Receipt)
  9. `PATCH /api/v1/messages/:id/seen` (Single Message Seen Receipt)
  10. `PATCH /api/v1/conversations/:id/seen` (Conversation Seen Receipt)
  11. `PATCH /api/v1/conversations/:id/archive` (Archive Conversation)
  12. `GET /api/v1/conversations?archived=true` (List Archived Conversations)
  13. `PATCH /api/v1/conversations/:id/archive` with `{ archived: false }` (Restore Conversation)
  14. `GET /api/v1/conversations/:id` (Fetch Conversation with Partner Profile)
  15. `DELETE /api/v1/messages/:id` (Soft Delete For Me)
  16. Real-time Socket.IO (`message:send` &rarr; `message:new` &rarr; `message:delivered` &rarr; `message:seen`)

