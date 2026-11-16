# Flutter / Mobile App - Complete Chat Feature Implementation Plan

> **Audience:** Flutter / Mobile App Team (BLoC, DTOs, Socket.IO, Repositories).  
> **Status:** Backend Complete, Verified & Live on Dev Server (`http://localhost:5001`).  
> **Verification Suite:** `src/scripts/test-message-suite.js` (All Tests Passing).

---

## 1. Executive Summary & What Was Fixed

All issues and requests raised by the mobile team on 2026-11-12 have been implemented, resolved, and verified:

1. **Typing Relay (P0) — RESOLVED:**
   - Server now relays `typing { conversationId, from }` and `stop_typing { conversationId, from }` to the **other participant only**.
   - Emits an ACK callback `{ success: true }`.
2. **Report Body Key & Reasons (P0) — RESOLVED:**
   - `POST /api/v1/reports` now accepts `targetUserId`, `reportedUserId`, and `userId`.
   - Added `"inappropriate_content"` to allowed reasons alongside `"fake_profile"`, `"harassment"`, `"inappropriate_photo"`, `"spam"`, `"underage"`, `"already_married"`, and `"other"`.
3. **Receipts Standardization (P0) — RESOLVED:**
   - Both socket and REST receipts now emit to the **sender(s) only** (no echo back to the reader, no room broadcast).
   - Standardized receipt payload:
     ```json
     {
       "conversationId": "...",
       "messageIds": ["..."],
       "messageId": "...",
       "by": "<userId who triggered it>",
       "at": "<ISO-date>"
     }
     ```
   - Includes legacy aliases (`deliveredTo: by`, `seenBy: by`, `readBy: by`) for backward compatibility.
4. **Duplicate Message Events (P1) — RESOLVED:**
   - `message:new` is delivered to the **receiver only**.
   - `message:sent` is delivered to the **sender's other devices** for cross-device synchronization.
   - Senders no longer receive `message:new`.
5. **Replies / Quoted Messages (P1) — IMPLEMENTED:**
   - All send paths accept `replyToId` (REST and Socket).
   - Server validates target message belongs to the same conversation.
   - Populates `replyTo` object on send, list, and socket broadcasts:
     ```ts
     replyTo?: {
       _id: string;
       senderId: string;
       messageType: "text" | "image";
       text?: string;
       attachmentUrl?: string | null;
       deletedForMe?: boolean;
     } | null;
     ```
6. **Presence / "Online" Indicator (P1) — IMPLEMENTED:**
   - `partner.isOnline: boolean` is now returned on `GET /conversations`, `GET /conversations/:id`, and `GET /matches/my-matches`.
   - Real-time `presence { userId, online: boolean, lastActiveAt }` is emitted to matched partners on connect and disconnect.
7. **Mute Conversation (P1) — IMPLEMENTED:**
   - `PATCH /api/v1/conversations/:id/mute` (`{ "muted": true, "until"?: "<ISO>" }`).
   - `isMuted: boolean` returned on conversation objects.
   - New messages still increment unread counter, but push/in-app notifications are suppressed for that user.
8. **Clear Chat (P1) — IMPLEMENTED:**
   - `DELETE /api/v1/conversations/:id/messages` soft-deletes all messages in the thread for the caller.
9. **Device Push Tokens (P1) — IMPLEMENTED:**
   - `POST /api/v1/devices` (`{ token, platform: "android" | "ios" | "web" }`).
   - `DELETE /api/v1/devices/:token` on logout.
10. **Partner Profile View for Matched Pairs — RESOLVED:**
    - `GET /api/v1/profiles/:partnerUserId` now permits active matches to view full profile cards even if status is pending moderation or hidden.
11. **Blocks Listing Shape Documented & Enriched:**
    - `GET /api/v1/blocks` now returns enriched `blockedUserId`, `blockedUser`, and `target` with `_id, fullName, gender, isVerified, photoUrl`.

---

## 2. Updated Data Contracts for Mobile DTOs

### 2.1 MessageDto
```dart
class MessageDto {
  final String id;
  final String conversationId;
  final String senderId;
  final String receiverId;
  final String messageType; // 'text' | 'image'
  final String text;
  final String? attachmentUrl;
  final bool isDelivered;
  final DateTime? deliveredAt;
  final bool isRead;
  final DateTime? readAt;
  final bool isSeen;
  final DateTime? seenAt;
  final bool deletedForMe;
  final String? replyToId;
  final ReplyToDto? replyTo;
  final DateTime createdAt;

  MessageDto({
    required this.id,
    required this.conversationId,
    required this.senderId,
    required this.receiverId,
    required this.messageType,
    required this.text,
    this.attachmentUrl,
    required this.isDelivered,
    this.deliveredAt,
    required this.isRead,
    this.readAt,
    required this.isSeen,
    this.seenAt,
    required this.deletedForMe,
    this.replyToId,
    this.replyTo,
    required this.createdAt,
  });

  factory MessageDto.fromJson(Map<String, dynamic> json) {
    return MessageDto(
      id: json['_id'] as String,
      conversationId: json['conversationId'] as String,
      senderId: json['senderId'] as String,
      receiverId: json['receiverId'] as String,
      messageType: json['messageType'] as String? ?? 'text',
      text: json['text'] as String? ?? '',
      attachmentUrl: json['attachmentUrl'] as String?,
      isDelivered: json['isDelivered'] as bool? ?? false,
      deliveredAt: json['deliveredAt'] != null ? DateTime.tryParse(json['deliveredAt']) : null,
      isRead: json['isRead'] as bool? ?? false,
      readAt: json['readAt'] != null ? DateTime.tryParse(json['readAt']) : null,
      isSeen: json['isSeen'] as bool? ?? json['isRead'] as bool? ?? false,
      seenAt: json['seenAt'] != null ? DateTime.tryParse(json['seenAt']) : null,
      deletedForMe: json['deletedForMe'] as bool? ?? false,
      replyToId: json['replyToId'] as String?,
      replyTo: json['replyTo'] != null ? ReplyToDto.fromJson(json['replyTo']) : null,
      createdAt: DateTime.parse(json['createdAt']),
    );
  }
}

class ReplyToDto {
  final String id;
  final String senderId;
  final String messageType;
  final String text;
  final String? attachmentUrl;
  final bool deletedForMe;

  ReplyToDto({
    required this.id,
    required this.senderId,
    required this.messageType,
    required this.text,
    this.attachmentUrl,
    required this.deletedForMe,
  });

  factory ReplyToDto.fromJson(Map<String, dynamic> json) {
    return ReplyToDto(
      id: json['_id'] as String,
      senderId: json['senderId'] as String,
      messageType: json['messageType'] as String? ?? 'text',
      text: json['text'] as String? ?? '',
      attachmentUrl: json['attachmentUrl'] as String?,
      deletedForMe: json['deletedForMe'] as bool? ?? false,
    );
  }
}
```

### 2.2 Standardized Receipt Event Payload
```dart
class ReceiptDto {
  final String conversationId;
  final List<String> messageIds;
  final String? messageId;
  final String by;
  final DateTime at;

  ReceiptDto({
    required this.conversationId,
    required this.messageIds,
    this.messageId,
    required this.by,
    required this.at,
  });

  factory ReceiptDto.fromJson(Map<String, dynamic> json) {
    final ids = (json['messageIds'] as List<dynamic>?)
            ?.map((e) => e.toString())
            .toList() ??
        (json['messageId'] != null ? [json['messageId'].toString()] : []);

    return ReceiptDto(
      conversationId: json['conversationId'] as String,
      messageIds: ids,
      messageId: json['messageId'] as String? ?? (ids.isNotEmpty ? ids.first : null),
      by: json['by'] as String? ?? json['seenBy'] as String? ?? json['deliveredTo'] as String? ?? '',
      at: DateTime.parse(json['at'] ?? json['readAt'] ?? json['deliveredAt'] ?? DateTime.now().toIso8601String()),
    );
  }
}
```

---

## 3. Step-by-Step Implementation Roadmap for Flutter App

```mermaid
flowchart TD
    P0["Step 0: Config & Base URLs"] --> P1["Step 1: DTO Updates & Mappers"]
    P1 --> P2["Step 2: Realtime Socket Data Source"]
    P2 --> P3["Step 3: Typing & Presence Integration"]
    P3 --> P4["Step 4: Quoted Reply UI & Actions"]
    P4 --> P5["Step 5: Mute, Clear Chat & Devices"]

    subgraph "Step 0: Config"
        A1["Set dev.json: SOCKET_URL = http://localhost:5001"]
        A2["Set dev.json: API_URL = http://localhost:5001/api/v1"]
    end

    subgraph "Step 1: Models"
        B1["Add replyToId & replyTo in MessageDto"]
        B2["Add isMuted & isOnline in ConversationDto"]
        B3["Add ReceiptDto parser"]
    end

    subgraph "Step 2: Socket Streams"
        C1["Listen message:new -> emit message:delivered"]
        C2["Listen message:delivered -> update ticks to double-grey"]
        C3["Listen message:seen -> update ticks to double-blue"]
    end

    subgraph "Step 3: Realtime UI"
        D1["Listen typing / stop_typing -> show header status"]
        D2["Listen presence -> update peer online badge"]
    end

    subgraph "Step 4: UI Features"
        E1["Wire swipe-to-reply -> pass replyToId"]
        E2["Render quote preview box in bubble"]
    end

    subgraph "Step 5: Actions"
        F1["Wire Mute (PATCH /conversations/:id/mute)"]
        F2["Wire Clear Chat (DELETE /conversations/:id/messages)"]
        F3["Register Device Push Token (POST /devices)"]
    end
```

---

### Step 0: Base URLs & Flavor Configuration
Update `assets/config/dev.json`:
```json
{
  "API_BASE_URL": "http://localhost:5001/api/v1",
  "SOCKET_URL": "http://localhost:5001"
}
```

---

### Step 1: DTOs & Domain Mapper
1. Update `MessageDto` with `replyToId`, `replyTo`, `isDelivered`, `isSeen`, `deliveredAt`, `seenAt`, `deletedForMe`.
2. Tick Status Mapping Logic:
   ```dart
   enum MessageStatus { sending, sent, delivered, seen }

   MessageStatus resolveMessageStatus(MessageDto msg) {
     if (msg.isSeen || msg.isRead) return MessageStatus.seen;
     if (msg.isDelivered) return MessageStatus.delivered;
     return MessageStatus.sent;
   }
   ```

---

### Step 2: ChatSocketDataSource Implementation
Create `messaging/data/datasources/chat_socket_data_source.dart`:

```dart
class ChatSocketDataSource {
  final IO.Socket _socket;

  // StreamControllers for clean repository consumption
  final _messageNewController = StreamController<MessageDto>.broadcast();
  final _messageSentController = StreamController<MessageDto>.broadcast();
  final _deliveredController = StreamController<ReceiptDto>.broadcast();
  final _seenController = StreamController<ReceiptDto>.broadcast();
  final _typingController = StreamController<TypingEvent>.broadcast();
  final _presenceController = StreamController<PresenceEvent>.broadcast();

  Stream<MessageDto> get onMessageNew => _messageNewController.stream;
  Stream<MessageDto> get onMessageSent => _messageSentController.stream;
  Stream<ReceiptDto> get onMessageDelivered => _deliveredController.stream;
  Stream<ReceiptDto> get onMessageSeen => _seenController.stream;
  Stream<TypingEvent> get onTyping => _typingController.stream;
  Stream<PresenceEvent> get onPresence => _presenceController.stream;

  ChatSocketDataSource({required String socketUrl, required String token})
      : _socket = IO.io(
          socketUrl,
          IO.OptionBuilder()
              .setTransports(['websocket'])
              .setAuth({'token': token})
              .enableAutoConnect()
              .build(),
        ) {
    _initListeners();
  }

  void _initListeners() {
    _socket.on('message:new', (data) {
      if (data != null) {
        _messageNewController.add(MessageDto.fromJson(data));
      }
    });

    _socket.on('message:sent', (data) {
      if (data != null) {
        _messageSentController.add(MessageDto.fromJson(data));
      }
    });

    _socket.on('message:delivered', (data) {
      if (data != null) {
        _deliveredController.add(ReceiptDto.fromJson(data));
      }
    });

    _socket.on('message:seen', (data) {
      if (data != null) {
        _seenController.add(ReceiptDto.fromJson(data));
      }
    });

    _socket.on('typing', (data) {
      if (data != null) {
        _typingController.add(TypingEvent(
          conversationId: data['conversationId'],
          fromUserId: data['from'],
          isTyping: true,
        ));
      }
    });

    _socket.on('stop_typing', (data) {
      if (data != null) {
        _typingController.add(TypingEvent(
          conversationId: data['conversationId'],
          fromUserId: data['from'],
          isTyping: false,
        ));
      }
    });

    _socket.on('presence', (data) {
      if (data != null) {
        _presenceController.add(PresenceEvent(
          userId: data['userId'],
          isOnline: data['online'] ?? false,
          lastActiveAt: data['lastActiveAt'] != null ? DateTime.tryParse(data['lastActiveAt']) : null,
        ));
      }
    });
  }

  // Socket Actions
  void joinConversation(String conversationId) {
    _socket.emitWithAck('conversation:join', {'conversationId': conversationId}, ack: (_) {});
  }

  void leaveConversation(String conversationId) {
    _socket.emit('conversation:leave', {'conversationId': conversationId});
  }

  void emitDelivered({String? messageId, String? conversationId}) {
    _socket.emitWithAck('message:delivered', {
      if (messageId != null) 'messageId': messageId,
      if (conversationId != null) 'conversationId': conversationId,
    }, ack: (_) {});
  }

  void emitSeen({String? messageId, String? conversationId}) {
    _socket.emitWithAck('message:seen', {
      if (messageId != null) 'messageId': messageId,
      if (conversationId != null) 'conversationId': conversationId,
    }, ack: (_) {});
  }

  void emitTyping(String conversationId) {
    _socket.emitWithAck('typing', {'conversationId': conversationId}, ack: (_) {});
  }

  void emitStopTyping(String conversationId) {
    _socket.emitWithAck('stop_typing', {'conversationId': conversationId}, ack: (_) {});
  }

  void dispose() {
    _socket.disconnect();
    _socket.dispose();
  }
}
```

---

### Step 3: Screen Lifecycle & Tick Receipt Flow
1. **When Entering Chat Room (`/chat/room`):**
   - Call `chatSocketDataSource.joinConversation(conversationId)`.
   - Call `GET /api/v1/conversations/:id/messages?limit=30` to load initial page.
   - Emit `chatSocketDataSource.emitSeen(conversationId: conversationId)` and call `PATCH /api/v1/conversations/:id/seen`.
2. **When New Message Arrives (`onMessageNew`):**
   - Append to list.
   - If user is currently inside this conversation:
     - Emit `chatSocketDataSource.emitDelivered(messageId: msg.id)`.
     - Emit `chatSocketDataSource.emitSeen(messageId: msg.id)`.
   - If user is on inbox or another screen:
     - Emit `chatSocketDataSource.emitDelivered(messageId: msg.id)` (sender receives double grey check).
3. **When Sender Receives Receipts:**
   - On `onMessageDelivered`: update messages where `id in receipt.messageIds` to `isDelivered = true`.
   - On `onMessageSeen`: update messages where `id in receipt.messageIds` to `isSeen = true, isRead = true`.
4. **When Exiting Chat Room:**
   - Call `chatSocketDataSource.leaveConversation(conversationId)`.

---

### Step 4: Quoted Reply Implementation
1. **Swipe to Reply:**
   - Sets state `replyingTo = targetMessage`.
   - Shows reply bar above composer with quote preview and dismiss `✕` button.
2. **Sending Reply:**
   - Send `replyToId: replyingTo.id` in `POST /api/v1/conversations/:id/messages` or Socket `message:send`.
   - Clear `replyingTo` state.
3. **Rendering Quote Bubble:**
   - If `msg.replyTo != null`:
     - Render small rounded box with vertical border accent inside message bubble.
     - Show quote text (or "Photo" if `messageType == 'image'`).
     - Tapping the quote scrolls to the quoted message.

---

### Step 5: Ancillary Features

#### A. Mute Conversation
- **Toggle Mute:** `PATCH /api/v1/conversations/:id/mute`
  - Body: `{"muted": true}` or `{"muted": false}`
- Updates `isMuted` locally in conversation tile.

#### B. Clear Chat
- **Action Sheet &rarr; Clear Chat:** `DELETE /api/v1/conversations/:id/messages`
- On success: clear local messages list for this conversation.

#### C. Unmatched Tab
- Wired to `GET /api/v1/matches?status=unmatched` (or `GET /api/v1/matches/unmatched`).

#### D. Device Push Registration (FCM Setup)
- On FCM token generated / refreshed:
  ```http
  POST /api/v1/devices
  Authorization: Bearer <token>
  Body: { "token": "<fcm_token>", "platform": "android" }
  ```
- On user logout:
  ```http
  DELETE /api/v1/devices/<fcm_token>
  ```

---

## 4. Test Accounts & Verification Credentials

| User | Email | Phone | Password | User ID |
| :--- | :--- | :--- | :--- | :--- |
| **User A (Male)** | `user@example.com` | `+8801711000002` | `user1234` | `6af4469dac7e106dffb18fc4` |
| **User B (Female)** | `user1@example.com` | `+8801711000001` | `user1234` | `6af44cb2ac7e106dffb19077` |

- **Matched Thread ID:** `6af5623746ff650a1912952a` (actively matched and ready for testing).

