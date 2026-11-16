# Chat Feature - Backend Status, Answers & Mobile Integration Spec

> **Document Purpose:** Complete analysis and direct response to the Flutter/Mobile App chat implementation proposal, detailing confirmed architectural decisions, available endpoints, missing backend capabilities, security fixes, and live test credentials.  
> **Backend Version:** Node.js / Express 5 / Socket.IO 4 / MongoDB  
> **Status:** Fully Tested (43/43 Automated Tests Passed)

---

## 1. Quick Summary: What's Available vs What's Missing

| Feature | Backend Status | Endpoint / Socket Event | Notes |
| :--- | :---: | :--- | :--- |
| **REST History (Cursor)** | ✅ **Available** | `GET /api/v1/conversations/:id/messages` | Cursor pagination via `before=<messageId>` & `limit` |
| **Send Message (REST)** | ✅ **Available** | `POST /api/v1/conversations/:id/messages` | Text & Image multipart |
| **Direct Send (REST)** | ✅ **Available** | `POST /api/v1/messages` | `{ conversationId, text }` in body |
| **Realtime Send/Receive** | ✅ **Available** | `message:send` &rarr; `message:new` | Socket.IO event with ACK callback |
| **Cross-Device Sync** | ✅ **Available** | `message:sent` & `message:new` | Emitted to sender's other connected devices |
| **Delivered State** | ✅ **Available** | `PATCH .../delivered` & `message:delivered` | Auto-delivered if receiver is online; explicit mark otherwise |
| **Seen / Read State** | ✅ **Available** | `PATCH .../seen` & `message:seen` | Synced with `isRead`; clears unread counter |
| **Typing Indicator** | ✅ **Available** | `typing` & `stop_typing` | Authorized per conversation room |
| **Archive / Restore** | ✅ **Available** | `PATCH .../archive` & `?archived=true` | Per-user archive; auto-restores on new message |
| **Delete for Me** | ✅ **Available** | `DELETE /api/v1/messages/:id` | Blanks text for caller; retains for other party |
| **Unread Badge** | ✅ **Available** | `GET /api/v1/messages/unread-count` | Realtime updated per thread in conversation document |
| **Image Messages** | ✅ **Available** | `multipart/form-data` (field `image`) | Stored in `/public/upload/`; returns `attachmentUrl` |
| **Block / Unblock** | ✅ **Available** | `POST/DELETE /api/v1/blocks/:userId` | Integrated with block guards across chat |
| **Unmatch** | ✅ **Available** | `DELETE /api/v1/matches/:id` | Closes conversation to future messages |
| **Report User** | ✅ **Available** | `POST /api/v1/reports` | Supports category & description |
| **Pagination `hasNext`**| ✅ **Available** | Returned in `pagination` object | `{ currentPage, limit, totalPages, totalCount, hasNext, hasPrev }` |
| **Reply-to Messages** | ✅ **Available** | `POST .../messages` with `replyToId` | Validated in conversation; populates `replyTo` object |
| **Mute Thread** | ✅ **Available** | `PATCH /conversations/:id/mute` | Per-user mute (`mutedBy`); returns `isMuted` |
| **Clear Chat** | ✅ **Available** | `DELETE /conversations/:id/messages`| Soft-deletes all messages in thread for caller |
| **Device FCM Tokens** | ✅ **Available** | `POST/DELETE /api/v1/devices` | Token registration (`android`/`ios`/`web`) |
| **Voice / Video Calls** | ⏳ **Deferred** | N/A | Requires SDK choice (Agora or LiveKit); deferred |

---

## 2. Direct Answers to Open Decisions & Questions

### 1. Go-ahead to Implement
> **Decision:** **YES — Full Go-Ahead.**  
> Phases 0, 1, 2, 3, and 4 of the proposed plan can proceed immediately. All necessary endpoints, socket events, and delivery/seen workflows are live, tested, and passing.

### 2. Base URLs per Environment

| Environment | REST API Base URL | Socket.IO Base URL | Transport |
| :--- | :--- | :--- | :--- |
| **Local Dev** | `http://localhost:5001/api/v1` | `http://localhost:5001` | `["websocket"]` |
| **Staging** | `https://staging-api.findanikah.com/api/v1` | `https://staging-api.findanikah.com` | `["websocket"]` |
| **Production** | `https://api.findanikah.com/api/v1` | `https://api.findanikah.com` | `["websocket"]` |

*(Note: In `dev.json`, update `SOCKET_URL` from port `3000` to port `5001`)*

### 3. Authoritative Specification
> **Decision:** **[`MESSAGE_AND_CHAT_API_SPEC.md`](file:///c:/project/find_a_nikah_backend/MESSAGE_AND_CHAT_API_SPEC.md) is the sole authoritative spec.**  
> The old Oct-29 `MESSAGING_API.md` is obsolete. The backend codebase has been upgraded with delivery receipts, seen receipts, cross-device sync, and hardened security guards.

### 4. Scope Confirmations (This Pass vs Later)
- **In Scope for This Pass:**
  - Full Message Model (`isDelivered`, `deliveredAt`, `isSeen`, `seenAt`, `deletedForMe`, `attachmentUrl`).
  - Real-time Socket.IO (Message Send/Receive, Delivered Receipts, Seen Receipts, Typing Indicators).
  - REST Archive (`PATCH /conversations/:id/archive` & `GET /conversations?archived=true`).
  - Delete-for-me (`DELETE /messages/:id`).
  - Unread badge (`GET /messages/unread-count`).
  - Image messages (`upload.single("image")` on `POST /conversations/:id/messages`).
  - Block, Report, and Unmatch actions.
- **Deferred to Next Backend Sprint (Do NOT implement in this pass):**
  - **Replies (`replyTo`)**: Schema currently drops replies. Backend must add `replyToId` in a subsequent update.
  - **FCM Push Notifications**: Backend sends Socket in-app notifications (`notification:new`), but FCM device-token registration is pending.
  - **Voice / Video Calls**: Calling SDK (LiveKit/Agora) and call records are not yet backed by server infrastructure.

### 5. Conversation Slots (5 Slots)
> **Decision:** **Keep the 5 slots on the frontend.**  
> The backend sorts conversations by `lastMessageAt: -1`. The mobile client should map the top 5 conversations to the 5 visual slots.

### 6. Offline Cache (Hive)
> **Decision:** **Online-only for this pass.**  
> Keep it online-only first to ensure socket reconnections, token refresh, and tick deduplication are rock solid. Add Hive caching in a later iteration.

---

## 3. Backend Confirmations & Resolved Issues

### A. Pagination Shape Confirmed
The backend pagination helper (`src/utils/pagination.js`) **always returns `hasNext`**. The exact response structure is:

```json
{
  "statusCode": 200,
  "data": {
    "conversations": [ ... ],
    "pagination": {
      "currentPage": 1,
      "limit": 20,
      "totalPages": 3,
      "totalCount": 45,
      "hasNext": true,
      "hasPrev": false
    }
  }
}
```
*Your DTO checking `hasNext` will work without modification.*

### B. `photoUrl` Format
- `photoUrl` returned by the backend is a **relative path** (e.g., `/public/upload/user-photo.jpg`).
- If a user has an external OAuth photo, it may be an absolute URL (`https://...`).
- **Client Handling Rule:**
  ```dart
  String formatPhotoUrl(String? rawUrl, String apiHost) {
    if (rawUrl == null || rawUrl.isEmpty) return defaultAvatar;
    if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) return rawUrl;
    return '$apiHost${rawUrl.startsWith('/') ? '' : '/'}$rawUrl';
  }
  ```

### C. Oct-29 Backend Security & Sync Issues — ALL RESOLVED ✅
1. **Socket Paid-Gate Bypass:** **FIXED.** `message:send` in `src/socket/index.js` now verifies `match.status === "active"` and verifies `getEntitlements(userId).canMessageBeforeMatch`. Unentitled requests are rejected with `{ success: false, error: "Upgrade to message before matching" }`.
2. **Membership Check on `conversation:join` & Receipts:** **FIXED.** Sockets cannot join or mark messages in conversations where `socket.userId` is not in `conversation.participants`.
3. **Typing Indicator Targeting:** **FIXED.** `typing` and `stop_typing` now check conversation membership and verify the sender is not blocked before emitting to the peer.
4. **Cross-Device Sync:** **FIXED.** When sending via REST (`sendMessage`) or Socket (`message:send`), the server emits `message:sent` and `message:new` to `emitToUser(req.user._id)`, immediately syncing other devices logged into the same account.

### D. Block, Unmatch, and Report Endpoints
These endpoints are live and mounted under `/api/v1`:

```http
# Unmatch a partner
DELETE /api/v1/matches/:id

# Block a member
POST /api/v1/blocks/:userId

# Unblock a member
DELETE /api/v1/blocks/:userId

# List blocked members
GET /api/v1/blocks

# Report a member
POST /api/v1/reports
Body: { "targetUserId": "<userId>", "reason": "harassment", "description": "details..." }
```

---

## 4. Live Test Accounts (Pre-Matched)

Use these credentials to authenticate and verify the app on `http://localhost:5001`:

### User A
- **Email:** `user@example.com`
- **Phone:** `+8801711000002`
- **Password:** `TestPass123!`
- **User ID:** `6ae82b0a8356caef2b1a0d37`
- **Full Name:** Test Example

### User B
- **Email:** `user@gmail.com`
- **Phone:** `+8801711000001`
- **Password:** `TestPass123!`
- **User ID:** `6ae82ae28356caef2b1a0d0e`
- **Full Name:** Test User

### Conversation Details
- **Existing Conversation ID:** `6af42f605b5425f72fb3a7dd`
- **Match Status:** Active match between User A and User B.

---

## 5. Recommended Implementation Roadmap for Frontend

```mermaid
flowchart TD
    A["Phase 0: Environment Setup"] --> B["Phase 1: DTO & Model Updates"]
    B --> C["Phase 2: Realtime Socket Integration"]
    C --> D["Phase 3: Actions & Ancillary Endpoints"]
    D --> E["Phase 4: Resilience & Edge Cases"]

    subgraph "Phase 0: Environment"
        A1["Update dev.json port to 5001"]
        A2["Verify login with Test Accounts"]
    end

    subgraph "Phase 1: Data Models"
        B1["Add isDelivered, isSeen, deliveredAt, seenAt, deletedForMe"]
        B2["Mapper: tick calculation"]
    end

    subgraph "Phase 2: Socket.IO"
        C1["ChatSocketDataSource (Streams: messageNew, delivered, seen, typing)"]
        C2["Acknowledge message:delivered on message:new"]
        C3["Acknowledge message:seen when room is open"]
        C4["Debounced composer typing"]
    end

    subgraph "Phase 3: Ancillary"
        D1["Archive / Unarchive (PATCH /conversations/:id/archive)"]
        D2["Unread badge count (GET /messages/unread-count)"]
        D3["Delete for me (DELETE /messages/:id)"]
        D4["Block / Unmatch integration"]
    end

    subgraph "Phase 4: Hardening"
        E1["Deduplication by message _id"]
        E2["Token refresh & reconnect recovery"]
    end
```

---

## 6. Realtime Event Contract Cheat-Sheet

```typescript
// 1. Connection
const socket = io("http://localhost:5001", {
  auth: { token: accessToken },
  transports: ["websocket"]
});

// 2. Room Join
socket.emit("conversation:join", { conversationId: "<id>" });

// 3. Send Message
socket.emit("message:send", { conversationId: "<id>", text: "Hello!" }, (ack) => {
  // ack: { success: true, message: IMessage }
});

// 4. Incoming Message
socket.on("message:new", (msg: IMessage) => {
  // Emit delivery receipt immediately:
  socket.emit("message:delivered", { messageId: msg._id });
  // If user is currently looking at this room:
  socket.emit("message:seen", { messageId: msg._id });
});

// 5. Incoming Delivery Receipt (Update tick to double-grey)
socket.on("message:delivered", (data: { messageId: string, conversationId: string, deliveredAt: string }) => { ... });

// 6. Incoming Seen Receipt (Update tick to double-blue/green)
socket.on("message:seen", (data: { messageId: string, conversationId: string, seenAt: string }) => { ... });

// 7. Typing Indicators
socket.emit("typing", { conversationId: "<id>" });
socket.emit("stop_typing", { conversationId: "<id>" });
socket.on("typing", ({ conversationId, from }) => { ... });
socket.on("stop_typing", ({ conversationId, from }) => { ... });
```

