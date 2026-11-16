# Find A Nikah — Marriage Tab (Round 2 Engineering Specifications & Implementation Guide)

**Audience:** Mobile (Flutter) Lead Engineer, AI Successor Agent, Full-Stack QA  
**Date:** November 2026  
**Backend Status:** Node.js / Express 5 / MongoDB Atlas — **Verified (55/55 Marriage Suite Tests Passing, 33/33 Chat Suite Tests Passing)**  
**Target Server Base URL:** `http://localhost:5001/api/v1` (or your active dev ngrok tunnel pointing to port 5001)  
**Companion Documents:** `MARRIAGE_MOBILE_IMPLEMENTATION_PLAN.md`, `CHAT_FRONTEND_INTEGRATION_RESPONSE.md`, `MESSAGE_AND_CHAT_API_SPEC.md`

---

## Executive Summary & What Was Done

In response to the Flutter team's Round 2 follow-up inquiry, the backend team has implemented, hardened, and verified all 13 points (§1–§13). All changes are live on the running backend server daemon (`port: 5001`).

| Section | Topic | Verdict / Backend Implementation | Test Status |
|---|---|---|---|
| **§1** | Ethnicity Filter | Multi-value comma separated (`?ethnicity=Bengali,Arab`), regex synonym mapping (`BD` = `Bangladesh` = `Bengali`), OR matching, exclusion of null ethnicity when filter active. | ✅ PASS |
| **§2** | Distance Filter | `maxDistanceMiles` / `maxDistanceKm` official; `viewerHasNoLocation: true` flag returned when viewer has no coords; candidates without location excluded when filter is active; 1-decimal Haversine distance. | ✅ PASS |
| **§3** | Stale / Unavailable Target | Swiping, blocking, or reporting a deleted/suspended/blocked target returns `404` with `code: "TARGET_UNAVAILABLE"` for silent client drop. | ✅ PASS |
| **§4** | Repeated Swipes | 100% Idempotent `200 OK` on repeated likes, passes, and compliments. Does not duplicate matches, messages, or burn daily quota. | ✅ PASS |
| **§5** | Undo Rules | Sequential LIFO rewind stack; returns `400` with `code: "NO_PREVIOUS_PASS"` when stack empty; auto-drops stale passes (`TARGET_UNAVAILABLE`). | ✅ PASS |
| **§6** | Non-Mutual Compliments | Creates conversation immediately in `GET /conversations` with preview and unread count; visible in "who liked me"; 1–500 char validation (`INVALID_TEXT_LENGTH`). | ✅ PASS |
| **§7** | Cursor & Pagination | Stateless base64 JSON `{ lastId, exclude }`; changing filters resets cursor to page 1; stable compound sort; `limit=20` recommended (max 50). | ✅ PASS |
| **§8** | Report Reasons & Limits | 8 closed reasons; max 2000 chars description; `INVALID_REPORT_REASON` (`400`), `DUPLICATE_REPORT` (`409`), `DESCRIPTION_TOO_LONG` (`400`). | ✅ PASS |
| **§9** | Display Code Mappings | Complete closed enum tables provided for `involveFamily`, `getToknowDuration`, `marriageTimeline`, `maritalStatus`, `faith`, `religiousPractices`, and `lifestyle`. | ✅ PASS |
| **§10** | Card Data Guarantees | `images` always array; `isPremium` accurately reflects card owner; `matchScore` (60–98), `completeness` (0–100); server-relative `/public/upload/...` paths. | ✅ PASS |
| **§11** | Test Personas | Dedicated seed script `src/scripts/seed-deck-scenarios.js` seeds 6 distinct personas: Full, Minimal, NoPhoto, NoHeight/Loc, MutualPair, Blocked. | ✅ PASS |
| **§12** | Errors & Rate Limits | Structured `{ statusCode, success, message, code?, errors }` response envelope; fast swiping handled atomically; burst rate limits return `429` with `Retry-After`. | ✅ PASS |
| **§13** | Architectural Decisions | ISS-011: ignoring unknown keys in PATCH is intentional for forward-compatibility; `POST /blocks/:userId` path syntax is fully supported long-term. | ✅ PASS |

---

## §1. Ethnicity Filter Contract & Allowed Values (P0)

### 1.1 Storage & Query Format
- **Database Storage:** `profile.ethnicity` is stored as an array of strings: `["Bengali", "Arab"]`, `["Pakistani"]`, etc.
- **Query Parameter:** Send comma-separated values:
  ```http
  GET /api/v1/profiles/cards?ethnicity=Bengali,Arab
  GET /api/v1/profiles/cards?ethnicity=BD,PK
  ```
- **Matching Logic:** `OR` (Any-Of). If a candidate matches *any* of the requested ethnicities, they are included.

### 1.2 Synonym Mapping Table
The backend's regex parser automatically expands short codes, demonyms, and country names so the mobile app can send ISO country codes (`BD`, `PK`, `EG`) or country names:

| User Selection / Filter Value | Backend Regex Expansion | Matches Profiles Storing |
|---|---|---|
| `BD` or `Bangladesh` or `Bengali` | `(bangladesh\|bengali\|bd)` | `"Bengali"`, `"Bangladeshi"`, `"BD"`, `"Bangladesh"` |
| `PK` or `Pakistan` or `Pakistani` | `(pakistan\|pakistani\|pk)` | `"Pakistani"`, `"Pakistan"`, `"PK"` |
| `IN` or `India` or `Indian` | `(india\|indian\|in)` | `"Indian"`, `"India"`, `"IN"` |
| `EG` or `Egypt` or `Arab` | `(egypt\|egyptian\|arab\|eg)` | `"Arab"`, `"Egyptian"`, `"Egypt"`, `"EG"` |
| Any other country (e.g. `UK`, `Canada`) | Exact case-insensitive boundary match | Any string containing that token |

### 1.3 Handling of Profiles Without Ethnicity
- **When ethnicity filter is active:** Profiles with empty or null `ethnicity` are **excluded** from the deck.
- **When ethnicity filter is omitted ("Any / All"):** All profiles are included regardless of ethnicity.

### 1.4 Displaying Flags on Cards
The card payload returns `ethnicity: string[]`. For UI flag rendering:
```dart
String getFlagForEthnicity(String ethnicity) {
  final clean = ethnicity.trim().toLowerCase();
  if (clean.contains('bengali') || clean.contains('bangladesh') || clean == 'bd') return '🇧🇩';
  if (clean.contains('pakistan') || clean == 'pk') return '🇵🇰';
  if (clean.contains('india') || clean == 'in') return '🇮🇳';
  if (clean.contains('arab') || clean.contains('egypt') || clean == 'eg') return '🇪🇬';
  if (clean.contains('turk') || clean == 'tr') return '🇹🇷';
  if (clean.contains('morocc') || clean == 'ma') return '🇲🇦';
  if (clean.contains('somali') || clean == 'so') return '🇸🇴';
  return '🌍';
}
```

---

## §2. Distance Filter Contract & "No Location" Edge Cases (P0)

### 2.1 Parameter Names
- **Official Parameters:** `maxDistanceMiles` and `maxDistanceKm`.
- **Aliases:** `distanceKm` and `distance` are supported for backward compatibility.
- Example:
  ```http
  GET /api/v1/profiles/cards?maxDistanceMiles=50
  GET /api/v1/profiles/cards?maxDistanceKm=80
  ```

### 2.2 Edge Case: Viewer Has No Saved Location
If the viewer has never completed onboarding Step 11 (location coordinates are `null`), the backend returns HTTP `200` with an empty card list and a descriptive flag:
```json
{
  "statusCode": 200,
  "data": {
    "cards": [],
    "totalReturned": 0,
    "limit": 20,
    "hasMore": false,
    "nextCursor": null,
    "viewerHasNoLocation": true
  },
  "message": "Add your location to filter by distance",
  "success": true
}
```
**Flutter Implementation:**
```dart
if (response.data.viewerHasNoLocation == true) {
  // Show prompt banner: "Please set your location to filter by distance"
  // Action button: Navigate to Profile -> Edit Location
}
```

### 2.3 Edge Case: Candidate Has No Saved Location
- **When distance filter is active (`maxDistanceMiles > 0`):** Candidates with `distanceKm: null` are **excluded** because their proximity cannot be verified.
- **When distance filter is inactive ("Everywhere"):** Candidates without location are **included** with `distanceKm: null`.

### 2.4 Distance Precision & Privacy
- Distance is computed via the spherical Haversine formula against Earth radius $R = 6371\text{ km}$.
- Output is rounded to **1 decimal place** (e.g. `12.4`).
- **Privacy:** Precise candidate GPS coordinates are stripped before the response is serialized; only the relative `distanceKm` and candidate `city`/`country` are exposed.

---

## §3. Stale & Unavailable Cards ("Target Unavailable") (P0)

When a card is prefetched and held in client memory, its owner might deactivate, delete their account, or block the viewer.

### 3.1 Standardized Error Contract
If the user attempts to swipe (`pass`, `like`, `compliment`), block, or report an account that is no longer active:
- **HTTP Status:** `404 Not Found`
- **Error Body:**
  ```json
  {
    "statusCode": 404,
    "success": false,
    "message": "Target user unavailable",
    "code": "TARGET_UNAVAILABLE",
    "errors": []
  }
  ```

### 3.2 Flutter Swipe Handling
```dart
Future<void> handleSwipe(String targetUserId, SwipeAction action) async {
  try {
    final res = await api.post('/profiles/swipe', {
      'action': action.name,
      'targetUserId': targetUserId,
    });
    // Normal swipe success handling...
  } on DioException catch (e) {
    final code = e.response?.data['code'];
    if (code == 'TARGET_UNAVAILABLE') {
      // SILENT DROP: Discard the card from local deck without showing an error toast
      deckController.discardCurrentCardSilently();
      return;
    }
    // Generic error toast for network dropouts
    showToast(e.response?.data['message'] ?? 'Swipe failed');
  }
}
```

---

## §4. Repeated Swipes on the Same Target (P1)

All swipe actions are strictly **idempotent**. The server never creates duplicate records or duplicate match channels.

| Scenario | Server Response | Side Effects | Daily Quota Burned? |
|---|---|---|---|
| `like` followed by `like` | `200 OK` | Re-verifies match status; returns existing `isMatch`, `matchId`, `conversationId`. | **No** (Already liked) |
| `pass` followed by `pass` | `200 OK` | Upserts pass record idempotently. | **No** |
| `pass` followed by `like` | `200 OK` | Removes prior `pass`; inserts `like`; checks mutual match. | Yes (1 like consumed) |
| `like` followed by `pass` | `200 OK` | Removes prior `like`; inserts `pass`. | **No** |
| Duplicate `compliment` | `200 OK` | Updates compliment text; ensures conversation exists. | **No** (Deduplicated) |
| `like` on already matched user | `200 OK` | Returns `isMatch: true`, existing `matchId`, `conversationId`. | **No** |

---

## §5. Undo Rules & Multi-Rewind Stack (P1)

### 5.1 Sequential LIFO Rewind
The undo mechanism operates on a **LIFO stack**. The user can undo several times consecutively:
$$\text{Pass A} \rightarrow \text{Pass B} \rightarrow \text{Pass C} \xrightarrow{\text{Undo 1}} \text{Restores C} \xrightarrow{\text{Undo 2}} \text{Restores B} \xrightarrow{\text{Undo 3}} \text{Restores A}$$

### 5.2 Empty Stack Response
When no previous pass exists for the user:
- **HTTP Status:** `400 Bad Request`
- **Response Body:**
  ```json
  {
    "statusCode": 400,
    "success": false,
    "message": "No previous passed profile to rewind",
    "code": "NO_PREVIOUS_PASS",
    "errors": []
  }
  ```

### 5.3 Rewound Profile Deleted or Blocked
If a previously passed user deleted their account or blocked the viewer:
- The server removes that pass from the database so it never blocks the stack.
- Returns HTTP `404` with `code: "TARGET_UNAVAILABLE"`.
- Mobile client can immediately call undo again to restore the next valid card.

### 5.4 Undo Success Response
```json
{
  "statusCode": 200,
  "success": true,
  "message": "Previous profile restored to card deck",
  "data": {
    "action": "undo",
    "rewoundUserId": "6af44cb2ac7e106dffb19077",
    "userId": "6af44cb2ac7e106dffb19077",
    "targetUserId": "6af44cb2ac7e106dffb19077",
    "card": {
      "userId": "6af44cb2ac7e106dffb19077",
      "fullName": "Amina",
      "age": 25,
      "images": ["/public/upload/persona_a_1.jpg"],
      "marriageIntentions": { ... }
    }
  }
}
```

---

## §6. Non-Mutual Compliments (P1)

When User A sends a compliment to User B before User B has liked User A:

1. **Immediate Conversation Generation:** A conversation record is created immediately (`matchId: null`).
2. **Inbox Visibility:** The recipient sees the conversation immediately at the top of their `GET /conversations` inbox with:
   - `lastMessagePreview`: The compliment text
   - `lastMessageSender`: User A's ID
   - `unreadCount`: Incremented by +1
3. **"Who Liked Me" Section:** Appears in the recipient's "Who Liked Me" list with `isComplement: true` and the accompanying message text.
4. **Length Enforcement:** Compliment text must be between **1 and 500 characters**.
   - If empty: `400 Bad Request` (`"Compliment text is required"`).
   - If > 500 chars: `400 Bad Request` with `code: "INVALID_TEXT_LENGTH"`.
5. **Response Payload:**
   ```json
   {
     "statusCode": 200,
     "success": true,
     "message": "Compliment sent successfully",
     "data": {
       "action": "complement",
       "targetUserId": "6af44cb2ac7e106dffb19077",
       "text": "Assalamu Alaikum, I was inspired by your charity work!",
       "messageId": "6af7d5887662c27c8f0e8858",
       "conversationId": "6af5623746ff650a1912952a",
       "isMatch": false,
       "matchId": null
     }
   }
   ```

---

## §7. Cursor Pagination & Prefetch Guarantees (P1)

### 7.1 Cursor Structure & Binding
- **Structure:** Cursors are base64-encoded stateless JSON objects:
  `{"lastId":"6af44cb...","exclude":["..."]}`
- **Filter Invalidation:** A cursor is tightly bound to its filter set. If the user changes any filter (`minAge`, `maxAge`, `ethnicity`, `maxDistanceMiles`), the app **must discard** the previous cursor and restart with `cursor=null`.
- **Expiration:** Stateless (no server-side TTL), but should not be retained across app restarts.

### 7.2 Page Size & Order Stability
- **Recommended Page Size:** `limit=20` (Server clamps to minimum 1, maximum 50).
- **Sort Determinism:** Cards are sorted deterministically by:
  1. Descending shared interests with viewer
  2. Descending match score
  3. Descending profile completeness
  4. Most recent active timestamp (`lastActiveAt`)
- **Deduplication:** Server automatically excludes all previously swiped cards and blocked accounts. Client may pass `excludeIds` query param for in-memory deduplication.

---

## §8. Report Reasons & Limits (P1)

### 8.1 Closed Enum of Allowed Reasons
The backend strictly validates `reason` against these 8 enum values:

| Enum Code | Display Label in App |
|---|---|
| `fake_profile` | Fake Profile / Impersonation |
| `harassment` | Harassment / Inappropriate Behavior |
| `inappropriate_content` | Inappropriate Bio or Messages |
| `inappropriate_photo` | Inappropriate or Offensive Photo |
| `spam` | Spam or Commercial Solicitation |
| `underage` | Suspected Underage Member |
| `already_married` | Already Married / Violating Terms |
| `other` | Other Issue |

### 8.2 Error Responses
- **Invalid Reason:** HTTP `400 Bad Request` with `code: "INVALID_REPORT_REASON"`
- **Description Exceeds 2000 Chars:** HTTP `400 Bad Request` with `code: "DESCRIPTION_TOO_LONG"`
- **Duplicate Open Report:** HTTP `409 Conflict` with `code: "DUPLICATE_REPORT"`
  ```json
  {
    "statusCode": 409,
    "success": false,
    "message": "You already have an open report about them",
    "code": "DUPLICATE_REPORT"
  }
  ```

---

## §9. Display Values: Code-to-Text Mappings (P1)

Use these exact closed dictionaries in your Flutter app to translate backend codes into clean user-facing labels.

### 9.1 Marriage Intentions: `involveFamily`
| Backend Code | User-Facing Display Text |
|---|---|
| `immediately` | Involve families immediately |
| `early` | Involve families early on |
| `after_getting_to_know` | After getting to know each other |
| `before_meeting` | Before the first in-person meeting |
| `agree_together` | Decide and agree together |

### 9.2 Marriage Intentions: `getToknowDuration`
| Backend Code | User-Facing Display Text |
|---|---|
| `1-2_months` | 1–2 months |
| `3-4_months` | 3–4 months |
| `4-12_months` | 4–12 months |
| `1-2_years` | 1–2 years |
| `agree_together` | Decide together |

### 9.3 Marriage Intentions: `marriageTimeline`
| Backend Code | User-Facing Display Text |
|---|---|
| `asap` | As soon as possible |
| `1-2_months` | Within 1–2 months |
| `3-4_months` | Within 3–4 months |
| `4-12_months` | Within 4–12 months |
| `1-2_years` | Within 1–2 years |
| `3-4_years` | Within 3–4 years |
| `4+_years` | 4+ years |
| `agree_together` | Flexible / Decide together |

### 9.4 Marital Status: `maritalStatus`
| Backend Code | User-Facing Display Text |
|---|---|
| `never_married` | Never Married |
| `divorced` | Divorced |
| `widowed` | Widowed |
| `separated` | Separated |
| `annulled` | Annulled |

### 9.5 Religious Practices: `religiousPractices`
| Backend Code | User-Facing Display Text |
|---|---|
| `strictly_practising` | Strictly Practising |
| `actively_practising` | Actively Practising |
| `occasionally_practising` | Occasionally Practising |
| `not_practising_at_all` | Not Practising |

### 9.6 Spiritual Habits: `faith` (Array of Practices)
```dart
const Map<String, String> faithDisplayMap = {
  'prays_on_time': 'Prays on time',
  'prays_a_few_times_a_day': 'Prays regularly',
  'reciting_quran': 'Recites Quran',
  'quran_reading': 'Reads Quran daily',
  'completed_hajj': 'Completed Hajj',
  'completed_umrah': 'Completed Umrah',
  'fasting': 'Regular fasting',
  'charity_work': 'Active in charity',
  'sadaqah': 'Gives Sadaqah',
  'dhikr': 'Engages in Dhikr',
  'learning_arabic': 'Learning Arabic',
  'seeking_knowledge': 'Seeking Islamic knowledge',
  'hadith_learning': 'Studies Hadith',
  'seerah_studies': 'Studies Seerah',
  'good_akhlaq': 'Focus on Akhlaq',
  'sunnah_prayers': 'Prays Sunnah',
  'tahajudd': 'Prays Tahajjud',
  'masjid_regularly': 'Attends Masjid regularly',
  'friday_prayer': 'Attends Jummah',
};
```

---

## §10. Card Data Guarantees (P1)

1. **Photos Guarantee:**
   - `images` is always serialized as an array of strings (`string[]`).
   - `primaryPhoto` is `images[0] || null`.
   - If a member has no photos, `images` is `[]`. Render a gender-appropriate vector avatar placeholder.
2. **Image Paths:**
   - Server-relative paths (`/public/upload/...`) or absolute CDN URLs (`https://...`).
   - If path starts with `/`, prepend the server base origin: `http://localhost:5001${card.primaryPhoto}`.
3. **`city` and `country`:**
   - `country` defaults to `"Bangladesh"` if omitted.
   - `city` is `string` or `null`. Hero displays `"City, Country"` when city is present, or `"Country"` when city is null.
4. **`isPremium` Ownership:**
   - `card.isPremium` indicates whether the **card owner** has an active paid subscription or premium status.
   - Enables the golden crown badge on the card and the "Check if you match their filters" indicator.
5. **Score & Completeness Guarantees:**
   - `matchScore`: Always an integer between `60` and `98`.
   - `completeness`: Always an integer between `0` and `100`.
   - `age`: Whole number integer calculated from Date of Birth.

---

## §11. Seeded Test Personas & Dev Credentials (P2)

A dedicated seeding script is included in the backend: `src/scripts/seed-deck-scenarios.js`. Run it at any time with `node src/scripts/seed-deck-scenarios.js`.

### Available Test Accounts
All accounts share the default password: **`user1234`**

| Persona ID | Email | Persona Name & Role | Key Testing Characteristics |
|---|---|---|---|
| **User A** | `user@example.com` | Chat Tester (Male) | **Standard Test Viewer.** Log in as User A to view the female deck. |
| **User B** | `user1@example.com` | Chat TesterF (Female) | **Standard Test Target.** Used for bidirectional match & chat verification. |
| **Persona (a)** | `persona_a_full@example.com` | Amina Al-Mansoor | **Full Profile:** 5 photos, 100% completeness, premium crown, all verifications. |
| **Persona (b)** | `persona_b_minimal@example.com` | Sara Minimal | **Minimal Profile:** 1 photo, 35% completeness, basic student details. |
| **Persona (c)** | `persona_c_nophoto@example.com` | Fatima NoPhoto | **Zero Photos:** Tests avatar placeholder and photo request flow. |
| **Persona (d)** | `persona_d_nohloc@example.com` | Zainab NoLoc | **No Height / No Location:** `heightCm: null`, `location: null`. Excluded from distance filters. |
| **Persona (e1)** | `persona_e1_male@example.com` | Tariq Mutual | **Mutual Match Pair:** Tariq has already liked Maryam with a compliment. |
| **Persona (e2)** | `persona_e2_female@example.com` | Maryam Mutual | Log in as Maryam and like Tariq to verify immediate `isMatch: true` match dialog. |
| **Persona (f)** | `persona_f_blocked@example.com` | Layla Blocked | **Blocked Member:** User A has blocked Layla. Excluded from User A's deck; swiping returns `TARGET_UNAVAILABLE`. |

---

## §12. Rate Limits & Fast Swiping (P2)

1. **Atomic DB Execution:** Swipe actions are queued and executed atomically via MongoDB `$setOnInsert` and upsert operations.
2. **Burst Protection:** Swiping faster than 10 swipes/second triggers standard HTTP `429 Too Many Requests` with a `Retry-After: <seconds>` header.
3. **Recommended Client Debounce:** Flutter should throttle swipe button taps with a `200ms` debounce to preserve UI fluidness and animations.

---

## §13. Open Architecture Confirmations & Parked Features (P2)

### 13.1 ISS-011: Unknown Keys on `PATCH /profiles/me`
- **Confirmation:** The server **intentionally ignores unrecognized keys** with HTTP `200 OK`.
- **Reason:** Forward-compatibility for mobile releases. When mobile app v2.1 sends new fields (e.g. `careerAspirations`) to backend v2.0, the update succeeds without breaking existing profile fields. Invalid enum values or types on *known* fields continue to throw HTTP `400`.

### 13.2 Block Endpoint Path Syntax
- **Confirmation:** `POST /api/v1/blocks/:userId` is officially supported long-term.
- **Response Shape:**
  ```json
  {
    "statusCode": 200,
    "success": true,
    "message": "Amina is blocked",
    "data": {
      "blockedUserId": "6af44cb2ac7e106dffb19077"
    }
  }
  ```

### 13.3 Parked Features Roadmap
- **Favourites / Shortlist:** Will be added under `POST /profiles/:userId/favourite` and `GET /profiles/favourites`.
- **Shareable Profile Link:** Will resolve deep links via `GET /profiles/share/:token`.
- **Deck Sorting Filter:** Will accept `?sortBy=match_score|recently_active|distance`.
- **Filter Mismatch Indicator:** Will provide an endpoint `GET /profiles/:userId/match-eligibility` detailing which criteria match the other member's filters.

---

## Complete Flutter Dart DTO & Service Reference

Copy this clean, null-safe Dart service into your mobile repository (`lib/features/marriage/data/`):

```dart
import 'dart:convert';
import 'package:dio/dio.dart';

class SwipeCardDto {
  final String userId;
  final String profileId;
  final String fullName;
  final int? age;
  final int? heightCm;
  final String? city;
  final String country;
  final double? distanceKm;
  final List<String> images;
  final String? primaryPhoto;
  final int matchScore;
  final int completeness;
  final bool isVerified;
  final bool isPremium;
  final bool isFaceVerified;
  final Map<String, dynamic> marriageIntentions;
  final List<String> religiousPractices;
  final List<String> faith;
  final List<String> ethnicity;

  SwipeCardDto({
    required this.userId,
    required this.profileId,
    required this.fullName,
    this.age,
    this.heightCm,
    this.city,
    required this.country,
    this.distanceKm,
    required this.images,
    this.primaryPhoto,
    required this.matchScore,
    required this.completeness,
    required this.isVerified,
    required this.isPremium,
    required this.isFaceVerified,
    required this.marriageIntentions,
    required this.religiousPractices,
    required this.faith,
    required this.ethnicity,
  });

  factory SwipeCardDto.fromJson(Map<String, dynamic> json) {
    final rawImages = json['images'] is List ? List<String>.from(json['images']) : <String>[];
    return SwipeCardDto(
      userId: json['userId'] ?? '',
      profileId: json['profileId'] ?? '',
      fullName: json['fullName'] ?? 'Member',
      age: json['age'] as int?,
      heightCm: json['heightCm'] as int?,
      city: json['city'] as String?,
      country: json['country'] ?? 'Bangladesh',
      distanceKm: (json['distanceKm'] as num?)?.toDouble(),
      images: rawImages,
      primaryPhoto: json['primaryPhoto'] as String? ?? (rawImages.isNotEmpty ? rawImages.first : null),
      matchScore: json['matchScore'] ?? 60,
      completeness: json['completeness'] ?? 0,
      isVerified: json['isVerified'] ?? false,
      isPremium: json['isPremium'] ?? false,
      isFaceVerified: json['isFaceVerified'] ?? false,
      marriageIntentions: json['marriageIntentions'] is Map ? Map<String, dynamic>.from(json['marriageIntentions']) : {},
      religiousPractices: json['religiousPractices'] is List ? List<String>.from(json['religiousPractices']) : [],
      faith: json['faith'] is List ? List<String>.from(json['faith']) : [],
      ethnicity: json['ethnicity'] is List ? List<String>.from(json['ethnicity']) : [],
    );
  }
}

class SwipeDeckService {
  final Dio dio;
  SwipeDeckService(this.dio);

  Future<List<SwipeCardDto>> fetchCards({
    int limit = 20,
    String? cursor,
    int? minAge,
    int? maxAge,
    double? maxDistanceMiles,
    List<String>? ethnicities,
  }) async {
    final query = <String, dynamic>{
      'limit': limit,
      if (cursor != null) 'cursor': cursor,
      if (minAge != null) 'minAge': minAge,
      if (maxAge != null) 'maxAge': maxAge,
      if (maxDistanceMiles != null) 'maxDistanceMiles': maxDistanceMiles,
      if (ethnicities != null && ethnicities.isNotEmpty) 'ethnicity': ethnicities.join(','),
    };

    final res = await dio.get('/profiles/cards', queryParameters: query);
    final data = res.data['data'];
    final rawCards = data['cards'] as List? ?? [];
    return rawCards.map((c) => SwipeCardDto.fromJson(c)).toList();
  }

  Future<Map<String, dynamic>> swipe({
    required String action,
    required String targetUserId,
    String? text,
  }) async {
    final res = await dio.post('/profiles/swipe', data: {
      'action': action,
      'targetUserId': targetUserId,
      if (text != null) 'text': text,
    });
    return res.data['data'];
  }

  Future<SwipeCardDto?> undo() async {
    final res = await dio.post('/profiles/swipe', data: {'action': 'undo'});
    final cardData = res.data['data']?['card'];
    return cardData != null ? SwipeCardDto.fromJson(cardData) : null;
  }
}
```

