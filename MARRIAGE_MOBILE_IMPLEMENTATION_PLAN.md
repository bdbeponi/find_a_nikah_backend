# Marriage Tab (Swipe Deck, Profile, Block & Report) - Mobile Implementation Plan & Backend Response

> **Audience:** Flutter / Mobile App Team (BLoC, DTOs, Repository, UI).  
> **Backend Status:** Complete, Verified & Live on Dev Server (`http://localhost:5001`).  
> **Automated Test Suite:** `src/scripts/test-marriage-tab.js` (**53 Passed, 0 Failed**).

---

## 1. Executive Summary: What Was Built & Fixed

All issues and requests raised by the mobile team on 2026-11-12 have been resolved and verified on the server:

| Feature / Issue | Priority | Status | Resolution |
| :--- | :---: | :---: | :--- |
| **Rich Card Payload (§1)** | **P0** | ✅ **Done** | `GET /profiles/cards` now includes all rich details directly on each card: `marriageIntentions`, `aboutYou`, `religiousPractices`, `languages`, `motherTongue`, `personalityTraits`, `grewUpIn`, `nationality`, `lifestyle`, `faceVerification`, `isFaceVerified`, `isAgeVerified`, `isIdVerified`, `isPremium`, `heightCm`, `distanceKm`, and `age`. **Eliminates 1 + N requests!** |
| **Batch Endpoint (§1)** | **P1** | ✅ **Done** | `GET /api/v1/profiles/batch?ids=id1,id2` & `GET /api/v1/profiles?ids=id1,id2` available for multi-profile detail queries. |
| **Pagination / Cursor (§2)** | **P0** | ✅ **Done** | Returns `nextCursor: string \| null` and `hasMore: boolean`. Already-swiped (passed, liked, matched, blocked) profiles are permanently excluded in DB. The app can pass `?cursor=<nextCursor>` or `?excludeIds=id1,id2` to prefetch the next batch while user is swiping. |
| **Height Missing (ISS-001 / §3)** | **P0** | ✅ **Done** | Onboarding Step 4 previously bypassed saving demographics to `Profile`. Fixed: `heightCm`, `intent`, `referralSource`, `nationality`, `grewUpIn`, `ethnicity` now persist immediately to `Profile`. |
| **Distance & Location (§3)** | **P0/P1** | ✅ **Done** | Location coordinates are saved via Onboarding Step 11 (`latitude`, `longitude`) and `PATCH /profiles/me`. Straight-line `distanceKm` is calculated relative to viewer. `GET /profiles/cards` accepts `distanceKm`, `maxDistanceKm`, or `maxDistanceMiles` (auto-converted). |
| **Ethnicity Filter (§3)** | **P1** | ✅ **Done** | Filter by `?ethnicity=Bengali,Arab` (comma-separated string). Matches `profile.ethnicity`. |
| **Involve-Family (§3)** | **P1** | ✅ **Done** | Added `involveFamily: string` to `marriageIntentions` in `Profile` schema, saved during Onboarding Step 5 and `PATCH /profile/me`. |
| **Verification & Premium Flags (§3)** | **P1** | ✅ **Done** | Returned on cards: `isFaceVerified` (photo-verified badge), `isAgeVerified`, `isIdVerified`, `isPremium` (gold banner). |
| **Age Calculation (§3)** | **P1** | ✅ **Done** | Calculated from `dateOfBirth` on every card and detail call; handles leap years and month offsets. |
| **Compliment Spelling (§4)** | **P1** | ✅ **Done** | Server accepts both `"compliment"` AND `"complement"` interchangeably in `POST /profiles/swipe`. |
| **Empty Compliment Validation (§4)** | **P1** | ✅ **Done** | Validates text length; returns clean `400 Bad Request` ("Compliment text is required") instead of `500`. |
| **Match on Compliment (§4)** | **P1** | ✅ **Done** | If target previously liked viewer, compliment returns `isMatch: true`, creates active match, and delivers compliment as first message. |
| **Match Payload (§4)** | **P1** | ✅ **Done** | When `isMatch: true` (for both `like` and `compliment`), server returns `matchedUser: { _id, userId, fullName, photoUrl, age, gender }`, `matchId`, `conversationId`. |
| **Undo Rewind (§4)** | **P1** | ✅ **Done** | Rewinds the last pass, deletes `Pass` record, and returns `action: "undo"`, `rewoundUserId`, `userId`, `targetUserId`, and restored `card`. |
| **Block Member (§5)** | **P1** | ✅ **Done** | Bi-directional deck exclusion confirmed. Works without active match. Idempotent (`200 OK` on duplicate). Accepts `targetUserId` in body or `:userId` in URL. |
| **Blocks Shape (§5)** | **P1** | ✅ **Done** | `GET /api/v1/blocks` returns populated object under `blockedUserId`, with aliases `blockedUser`, `user`, and `target`. |
| **Report Member (§5)** | **P1** | ✅ **Done** | Accepts `reportedUserId`, `targetUserId`, and `userId`. Allowed reasons include `inappropriate_content`. Duplicate report returns `409 Conflict`. Reporting alone does not hide card (user can block). |
| **Matches Gender Flag (§6)** | **P1** | ✅ **Done** | `GET /matches/my-matches` returns `type: "marriage" \| "friend"` and `matchType: "marriage" \| "friend"`. Opposite-gender matches return `"marriage"`. |
| **Nested PATCH /profile/me (ISS-010 / §7)**| **P1** | ✅ **Done** | Server deep-merges subdocuments (`marriageIntentions`, `aboutYou`, `interests`, `lifestyle`, `location`) so updating one field never wipes the others. |

---

## 2. Updated Data Contracts for Mobile DTOs

### 2.1. Complete Swipe Card Model (`SwipeCardDto`)

Replace the old partial card DTO with this complete representation. Every field is returned directly in `GET /api/v1/profiles/cards`:

```dart
class SwipeCardDto {
  final String userId;
  final String profileId;
  final String fullName;
  final bool isVerified;
  final DateTime? lastActiveAt;
  final int? age;
  final DateTime? dateOfBirth;
  final String gender;
  final String religion;
  final List<String> faith;
  final List<String> ethnicity;
  final String country;
  final String? city;
  final double? distanceKm;
  final String aboutMe;
  final String educationLevel;
  final String professionTitle;
  final String maritalStatus;
  final int? heightCm;
  final List<String> images;
  final String? primaryPhoto;
  final Map<String, dynamic> interests;
  final List<String> allInterests;
  final List<String> sharedInterests;
  final int sharedCount;
  final int matchScore;
  final int completeness;

  // Rich Detail Fields (Formerly required 1+N requests)
  final MarriageIntentionsDto marriageIntentions;
  final AboutYouDto aboutYou;
  final List<String> religiousPractices;
  final List<String> languages;
  final List<String> motherTongue;
  final List<String> personalityTraits;
  final List<String> grewUpIn;
  final List<String> nationality;
  final Map<String, dynamic> lifestyle;
  final bool isFaceVerified;
  final bool isAgeVerified;
  final bool isIdVerified;
  final bool isPremium;

  SwipeCardDto({
    required this.userId,
    required this.profileId,
    required this.fullName,
    required this.isVerified,
    this.lastActiveAt,
    this.age,
    this.dateOfBirth,
    required this.gender,
    required this.religion,
    required this.faith,
    required this.ethnicity,
    required this.country,
    this.city,
    this.distanceKm,
    required this.aboutMe,
    required this.educationLevel,
    required this.professionTitle,
    required this.maritalStatus,
    this.heightCm,
    required this.images,
    this.primaryPhoto,
    required this.interests,
    required this.allInterests,
    required this.sharedInterests,
    required this.sharedCount,
    required this.matchScore,
    required this.completeness,
    required this.marriageIntentions,
    required this.aboutYou,
    required this.religiousPractices,
    required this.languages,
    required this.motherTongue,
    required this.personalityTraits,
    required this.grewUpIn,
    required this.nationality,
    required this.lifestyle,
    required this.isFaceVerified,
    required this.isAgeVerified,
    required this.isIdVerified,
    required this.isPremium,
  });

  factory SwipeCardDto.fromJson(Map<String, dynamic> json) {
    return SwipeCardDto(
      userId: json['userId'] ?? '',
      profileId: json['profileId'] ?? '',
      fullName: json['fullName'] ?? 'Member',
      isVerified: json['isVerified'] ?? false,
      lastActiveAt: json['lastActiveAt'] != null ? DateTime.tryParse(json['lastActiveAt']) : null,
      age: json['age'] as int?,
      dateOfBirth: json['dateOfBirth'] != null ? DateTime.tryParse(json['dateOfBirth']) : null,
      gender: json['gender'] ?? '',
      religion: json['religion'] ?? '',
      faith: (json['faith'] as List?)?.map((e) => e.toString()).toList() ?? [],
      ethnicity: (json['ethnicity'] as List?)?.map((e) => e.toString()).toList() ?? [],
      country: json['country'] ?? 'Bangladesh',
      city: json['city'],
      distanceKm: (json['distanceKm'] as num?)?.toDouble(),
      aboutMe: json['aboutMe'] ?? '',
      educationLevel: json['educationLevel'] ?? '',
      professionTitle: json['professionTitle'] ?? '',
      maritalStatus: json['maritalStatus'] ?? 'never_married',
      heightCm: json['heightCm'] as int?,
      images: (json['images'] as List?)?.map((e) => e.toString()).toList() ?? [],
      primaryPhoto: json['primaryPhoto'],
      interests: (json['interests'] as Map<String, dynamic>?) ?? {},
      allInterests: (json['allInterests'] as List?)?.map((e) => e.toString()).toList() ?? [],
      sharedInterests: (json['sharedInterests'] as List?)?.map((e) => e.toString()).toList() ?? [],
      sharedCount: json['sharedCount'] ?? 0,
      matchScore: json['matchScore'] ?? 60,
      completeness: json['completeness'] ?? 0,
      marriageIntentions: MarriageIntentionsDto.fromJson(json['marriageIntentions'] ?? {}),
      aboutYou: AboutYouDto.fromJson(json['aboutYou'] ?? {}),
      religiousPractices: (json['religiousPractices'] as List?)?.map((e) => e.toString()).toList() ?? [],
      languages: (json['languages'] as List?)?.map((e) => e.toString()).toList() ?? [],
      motherTongue: (json['motherTongue'] as List?)?.map((e) => e.toString()).toList() ?? [],
      personalityTraits: (json['personalityTraits'] as List?)?.map((e) => e.toString()).toList() ?? [],
      grewUpIn: (json['grewUpIn'] as List?)?.map((e) => e.toString()).toList() ?? [],
      nationality: (json['nationality'] as List?)?.map((e) => e.toString()).toList() ?? [],
      lifestyle: (json['lifestyle'] as Map<String, dynamic>?) ?? {},
      isFaceVerified: json['isFaceVerified'] ?? (json['faceVerification']?['isFaceVerified'] ?? false),
      isAgeVerified: json['isAgeVerified'] ?? false,
      isIdVerified: json['isIdVerified'] ?? false,
      isPremium: json['isPremium'] ?? false,
    );
  }
}

class MarriageIntentionsDto {
  final String? getToknowDuration;
  final String? marriageTimeline;
  final String? involveFamily;

  MarriageIntentionsDto({this.getToknowDuration, this.marriageTimeline, this.involveFamily});

  factory MarriageIntentionsDto.fromJson(Map<String, dynamic> json) {
    return MarriageIntentionsDto(
      getToknowDuration: json['getToknowDuration'],
      marriageTimeline: json['marriageTimeline'],
      involveFamily: json['involveFamily'],
    );
  }
}

class AboutYouDto {
  final bool bornMuslim;
  final bool haveChildren;
  final bool relocateAbroad;

  AboutYouDto({required this.bornMuslim, required this.haveChildren, required this.relocateAbroad});

  factory AboutYouDto.fromJson(Map<String, dynamic> json) {
    return AboutYouDto(
      bornMuslim: json['bornMuslim'] ?? true,
      haveChildren: json['haveChildren'] ?? false,
      relocateAbroad: json['relocateAbroad'] ?? false,
    );
  }
}
```

---

### 2.2. Swipe Response Model (`SwipeResponseDto`)

```dart
class SwipeResponseDto {
  final String action;
  final String targetUserId;
  final bool isMatch;
  final String? matchId;
  final String? conversationId;
  final String? messageId;
  final MatchedUserDto? matchedUser;

  SwipeResponseDto({
    required this.action,
    required this.targetUserId,
    this.isMatch = false,
    this.matchId,
    this.conversationId,
    this.messageId,
    this.matchedUser,
  });

  factory SwipeResponseDto.fromJson(Map<String, dynamic> json) {
    return SwipeResponseDto(
      action: json['action'] ?? '',
      targetUserId: json['targetUserId'] ?? '',
      isMatch: json['isMatch'] ?? false,
      matchId: json['matchId'],
      conversationId: json['conversationId'],
      messageId: json['messageId'],
      matchedUser: json['matchedUser'] != null ? MatchedUserDto.fromJson(json['matchedUser']) : null,
    );
  }
}

class MatchedUserDto {
  final String id;
  final String fullName;
  final String? photoUrl;
  final int? age;
  final String? gender;

  MatchedUserDto({required this.id, required this.fullName, this.photoUrl, this.age, this.gender});

  factory MatchedUserDto.fromJson(Map<String, dynamic> json) {
    return MatchedUserDto(
      id: json['_id'] ?? json['userId'] ?? '',
      fullName: json['fullName'] ?? 'Member',
      photoUrl: json['photoUrl'],
      age: json['age'] as int?,
      gender: json['gender'],
    );
  }
}
```

---

### 2.3. Undo Response Model (`UndoResponseDto`)

```dart
class UndoResponseDto {
  final String action;
  final String rewoundUserId;
  final SwipeCardDto? card;

  UndoResponseDto({required this.action, required this.rewoundUserId, this.card});

  factory UndoResponseDto.fromJson(Map<String, dynamic> json) {
    return UndoResponseDto(
      action: json['action'] ?? 'undo',
      rewoundUserId: json['rewoundUserId'] ?? json['userId'] ?? '',
      card: json['card'] != null ? SwipeCardDto.fromJson(json['card']) : null,
    );
  }
}
```

---

## 3. Step-by-Step Mobile Implementation Workflow

### Phase 1: Deck Initialization & Prefetching (No 1+N Calls)

1. **Initial Deck Load:**
   - Call `GET /api/v1/profiles/cards?limit=20` (optional filters: `minAge`, `maxAge`, `country`, `ethnicity`, `distanceKm`).
   - Store cards in local list `List<SwipeCardDto> deck`.
   - Store `nextCursor` from `response.data.nextCursor`.
   - **Do NOT make subsequent `GET /profiles/:userId` calls.** Every card in `deck` already has complete demographic, physical, intention, and verification data.
2. **Infinite Prefetching (Smooth Scrolling):**
   - When `deck.length <= 3` and `nextCursor != null`:
     ```dart
     final nextBatch = await apiClient.get(
       '/profiles/cards',
       queryParameters: {
         'limit': 15,
         'cursor': nextCursor,
         // or 'excludeIds': deck.map((c) => c.userId).join(',')
       },
     );
     deck.addAll(nextBatch.cards);
     nextCursor = nextBatch.nextCursor;
     ```

---

### Phase 2: Swipe Actions (`POST /api/v1/profiles/swipe`)

1. **Pass (✕ Button / Left Swipe):**
   ```dart
   final res = await apiClient.post('/profiles/swipe', data: {
     'action': 'pass',
     'targetUserId': currentCard.userId,
   });
   // Optimistically pop card; add to local undo stack
   ```
2. **Like (✓ Button / Right Swipe):**
   ```dart
   final res = await apiClient.post('/profiles/swipe', data: {
     'action': 'like',
     'targetUserId': currentCard.userId,
   });
   final swipeData = SwipeResponseDto.fromJson(res.data['data']);
   if (swipeData.isMatch) {
     // Show "It's a Match!" dialog with swipeData.matchedUser
     // Provide "Send a Message" button pointing to /chat/${swipeData.conversationId}
   }
   ```
3. **Compliment (✉ Button):**
   ```dart
   // Spelling: server accepts both "compliment" and "complement"
   final res = await apiClient.post('/profiles/swipe', data: {
     'action': 'compliment',
     'targetUserId': currentCard.userId,
     'text': complimentText.trim(),
   });
   final swipeData = SwipeResponseDto.fromJson(res.data['data']);
   if (swipeData.isMatch) {
     // Trigger match dialog
   } else {
     // Show toast: "Compliment sent!"
   }
   ```
4. **Undo (↶ Button):**
   ```dart
   final res = await apiClient.post('/profiles/swipe', data: {
     'action': 'undo',
   });
   final undoData = UndoResponseDto.fromJson(res.data['data']);
   if (undoData.card != null) {
     // Prepend undoData.card back onto the top of the deck!
     deck.insert(0, undoData.card!);
   }
   ```

---

### Phase 3: Block and Report Safety Operations

1. **Block Member:**
   - Call `POST /api/v1/blocks` with body `{"targetUserId": card.userId, "reason": "..."}` or `POST /api/v1/blocks/${card.userId}`.
   - Remove card immediately from the local deck.
   - Idempotent: repeated calls return `200 OK`.
   - Server automatically unmatches and bi-directionally excludes both users from all future card decks.
2. **Report Member:**
   - Call `POST /api/v1/reports` with:
     ```json
     {
       "reportedUserId": "...",
       "reason": "inappropriate_content", // harassment, fake_profile, spam, other
       "description": "Optional notes"
     }
     ```
   - If user already reported them: server returns `409 Conflict` ("You already have an open report about them"). Catch `409` and show info snackbar.
   - Reporting alone does not hide the card; prompt the user: *"Would you also like to block them?"*

---

### Phase 4: Match List Differentiation

In `GET /api/v1/matches/my-matches`:
- Read `match.type` or `match.matchType` (`"marriage"` vs `"friend"`).
- Opposite-gender matches will display `"marriage"`.
- If friendships from Feed exist, they will display `"friend"`.

---

## 4. Production-Ready Flutter / Dart Architecture & Code

Here is the complete, drop-in architecture for the Marriage tab.

### 4.1. Remote Data Source (`MarriageRemoteDataSource`)

```dart
import 'package:dio/dio.dart';

abstract class MarriageRemoteDataSource {
  Future<DeckResponseDto> getCards({
    int limit = 20,
    String? cursor,
    String? excludeIds,
    int? minAge,
    int? maxAge,
    String? country,
    String? ethnicity,
    double? distanceKm,
    double? latitude,
    double? longitude,
  });

  Future<SwipeResponseDto> swipe({
    required String action, // 'pass', 'like', 'compliment', 'undo'
    String? targetUserId,
    String? text,
  });

  Future<UndoResponseDto> undo();

  Future<void> blockUser(String targetUserId, {String? reason});

  Future<void> reportUser({
    required String reportedUserId,
    required String reason,
    String? description,
  });

  Future<List<SwipeCardDto>> getBatchProfiles(List<String> userIds);
}

class DeckResponseDto {
  final List<SwipeCardDto> cards;
  final int totalReturned;
  final int limit;
  final bool hasMore;
  final String? nextCursor;

  DeckResponseDto({
    required this.cards,
    required this.totalReturned,
    required this.limit,
    required this.hasMore,
    this.nextCursor,
  });

  factory DeckResponseDto.fromJson(Map<String, dynamic> json) {
    return DeckResponseDto(
      cards: (json['cards'] as List?)?.map((e) => SwipeCardDto.fromJson(e)).toList() ?? [],
      totalReturned: json['totalReturned'] ?? 0,
      limit: json['limit'] ?? 20,
      hasMore: json['hasMore'] ?? false,
      nextCursor: json['nextCursor'],
    );
  }
}

class MarriageRemoteDataSourceImpl implements MarriageRemoteDataSource {
  final Dio dio;

  MarriageRemoteDataSourceImpl({required this.dio});

  @override
  Future<DeckResponseDto> getCards({
    int limit = 20,
    String? cursor,
    String? excludeIds,
    int? minAge,
    int? maxAge,
    String? country,
    String? ethnicity,
    double? distanceKm,
    double? latitude,
    double? longitude,
  }) async {
    final query = <String, dynamic>{
      'limit': limit,
      if (cursor != null) 'cursor': cursor,
      if (excludeIds != null && excludeIds.isNotEmpty) 'excludeIds': excludeIds,
      if (minAge != null) 'minAge': minAge,
      if (maxAge != null) 'maxAge': maxAge,
      if (country != null) 'country': country,
      if (ethnicity != null) 'ethnicity': ethnicity,
      if (distanceKm != null) 'distanceKm': distanceKm,
      if (latitude != null) 'latitude': latitude,
      if (longitude != null) 'longitude': longitude,
    };

    final response = await dio.get('/profiles/cards', queryParameters: query);
    return DeckResponseDto.fromJson(response.data['data']);
  }

  @override
  Future<SwipeResponseDto> swipe({
    required String action,
    String? targetUserId,
    String? text,
  }) async {
    final data = <String, dynamic>{
      'action': action,
      if (targetUserId != null) 'targetUserId': targetUserId,
      if (text != null) 'text': text,
    };

    final response = await dio.post('/profiles/swipe', data: data);
    return SwipeResponseDto.fromJson(response.data['data']);
  }

  @override
  Future<UndoResponseDto> undo() async {
    final response = await dio.post('/profiles/swipe', data: {'action': 'undo'});
    return UndoResponseDto.fromJson(response.data['data']);
  }

  @override
  Future<void> blockUser(String targetUserId, {String? reason}) async {
    await dio.post('/blocks', data: {
      'targetUserId': targetUserId,
      if (reason != null) 'reason': reason,
    });
  }

  @override
  Future<void> reportUser({
    required String reportedUserId,
    required String reason,
    String? description,
  }) async {
    await dio.post('/reports', data: {
      'reportedUserId': reportedUserId,
      'reason': reason,
      if (description != null) 'description': description,
    });
  }

  @override
  Future<List<SwipeCardDto>> getBatchProfiles(List<String> userIds) async {
    if (userIds.isEmpty) return [];
    final response = await dio.get('/profiles/batch', queryParameters: {
      'ids': userIds.join(','),
    });
    final list = response.data['data']['profiles'] as List? ?? [];
    return list.map((e) => SwipeCardDto.fromJson(e)).toList();
  }
}
```

---

### 4.2. Repository Implementation (`MarriageRepository`)

```dart
abstract class MarriageRepository {
  Future<DeckResponseDto> loadInitialDeck();
  Future<DeckResponseDto> prefetchMore(String cursor, List<String> currentDeckIds);
  Future<SwipeResponseDto> pass(String targetUserId);
  Future<SwipeResponseDto> like(String targetUserId);
  Future<SwipeResponseDto> compliment(String targetUserId, String text);
  Future<SwipeCardDto?> undo();
  Future<void> block(String targetUserId, {String? reason});
  Future<void> report(String reportedUserId, String reason, {String? description});
}

class MarriageRepositoryImpl implements MarriageRepository {
  final MarriageRemoteDataSource remoteDataSource;

  MarriageRepositoryImpl({required this.remoteDataSource});

  @override
  Future<DeckResponseDto> loadInitialDeck() {
    return remoteDataSource.getCards(limit: 20);
  }

  @override
  Future<DeckResponseDto> prefetchMore(String cursor, List<String> currentDeckIds) {
    return remoteDataSource.getCards(
      limit: 15,
      cursor: cursor,
      excludeIds: currentDeckIds.join(','),
    );
  }

  @override
  Future<SwipeResponseDto> pass(String targetUserId) {
    return remoteDataSource.swipe(action: 'pass', targetUserId: targetUserId);
  }

  @override
  Future<SwipeResponseDto> like(String targetUserId) {
    return remoteDataSource.swipe(action: 'like', targetUserId: targetUserId);
  }

  @override
  Future<SwipeResponseDto> compliment(String targetUserId, String text) {
    return remoteDataSource.swipe(action: 'compliment', targetUserId: targetUserId, text: text);
  }

  @override
  Future<SwipeCardDto?> undo() async {
    final res = await remoteDataSource.undo();
    return res.card;
  }

  @override
  Future<void> block(String targetUserId, {String? reason}) {
    return remoteDataSource.blockUser(targetUserId, reason: reason);
  }

  @override
  Future<void> report(String reportedUserId, String reason, {String? description}) {
    return remoteDataSource.reportUser(
      reportedUserId: reportedUserId,
      reason: reason,
      description: description,
    );
  }
}
```

---

### 4.3. Marriage BLoC (`MarriageBloc`, `MarriageEvent`, `MarriageState`)

```dart
import 'package:flutter_bloc/flutter_bloc.dart';

// ---------------- EVENTS ----------------
abstract class MarriageEvent {}

class LoadDeckEvent extends MarriageEvent {}

class PrefetchDeckEvent extends MarriageEvent {}

class SwipePassEvent extends MarriageEvent {
  final SwipeCardDto card;
  SwipePassEvent(this.card);
}

class SwipeLikeEvent extends MarriageEvent {
  final SwipeCardDto card;
  SwipeLikeEvent(this.card);
}

class SwipeComplimentEvent extends MarriageEvent {
  final SwipeCardDto card;
  final String text;
  SwipeComplimentEvent(this.card, this.text);
}

class UndoSwipeEvent extends MarriageEvent {}

class BlockMemberEvent extends MarriageEvent {
  final String targetUserId;
  final String? reason;
  BlockMemberEvent(this.targetUserId, {this.reason});
}

class DismissMatchDialogEvent extends MarriageEvent {}

// ---------------- STATE ----------------
class MarriageState {
  final bool isLoading;
  final bool isPrefetching;
  final List<SwipeCardDto> cards;
  final List<SwipeCardDto> undoStack;
  final String? nextCursor;
  final bool hasMore;
  final String? errorMessage;
  final SwipeResponseDto? matchTrigger; // Non-null when "It's a Match!" should pop up

  MarriageState({
    this.isLoading = false,
    this.isPrefetching = false,
    this.cards = const [],
    this.undoStack = const [],
    this.nextCursor,
    this.hasMore = true,
    this.errorMessage,
    this.matchTrigger,
  });

  SwipeCardDto? get currentCard => cards.isNotEmpty ? cards.first : null;

  MarriageState copyWith({
    bool? isLoading,
    bool? isPrefetching,
    List<SwipeCardDto>? cards,
    List<SwipeCardDto>? undoStack,
    String? nextCursor,
    bool? hasMore,
    String? errorMessage,
    SwipeResponseDto? matchTrigger,
    bool clearMatch = false,
  }) {
    return MarriageState(
      isLoading: isLoading ?? this.isLoading,
      isPrefetching: isPrefetching ?? this.isPrefetching,
      cards: cards ?? this.cards,
      undoStack: undoStack ?? this.undoStack,
      nextCursor: nextCursor ?? this.nextCursor,
      hasMore: hasMore ?? this.hasMore,
      errorMessage: errorMessage,
      matchTrigger: clearMatch ? null : (matchTrigger ?? this.matchTrigger),
    );
  }
}

// ---------------- BLOC ----------------
class MarriageBloc extends Bloc<MarriageEvent, MarriageState> {
  final MarriageRepository repository;

  MarriageBloc({required this.repository}) : super(MarriageState(isLoading: true)) {
    on<LoadDeckEvent>(_onLoadDeck);
    on<PrefetchDeckEvent>(_onPrefetchDeck);
    on<SwipePassEvent>(_onSwipePass);
    on<SwipeLikeEvent>(_onSwipeLike);
    on<SwipeComplimentEvent>(_onSwipeCompliment);
    on<UndoSwipeEvent>(_onUndoSwipe);
    on<BlockMemberEvent>(_onBlockMember);
    on<DismissMatchDialogEvent>((event, emit) => emit(state.copyWith(clearMatch: true)));
  }

  Future<void> _onLoadDeck(LoadDeckEvent event, Emitter<MarriageState> emit) async {
    emit(state.copyWith(isLoading: true, errorMessage: null));
    try {
      final res = await repository.loadInitialDeck();
      emit(state.copyWith(
        isLoading: false,
        cards: res.cards,
        hasMore: res.hasMore,
        nextCursor: res.nextCursor,
      ));
    } catch (e) {
      emit(state.copyWith(isLoading: false, errorMessage: e.toString()));
    }
  }

  Future<void> _onPrefetchDeck(PrefetchDeckEvent event, Emitter<MarriageState> emit) async {
    if (state.isPrefetching || !state.hasMore || state.nextCursor == null) return;
    emit(state.copyWith(isPrefetching: true));

    try {
      final res = await repository.prefetchMore(
        state.nextCursor!,
        state.cards.map((c) => c.userId).toList(),
      );
      final updatedCards = List<SwipeCardDto>.from(state.cards)..addAll(res.cards);
      emit(state.copyWith(
        isPrefetching: false,
        cards: updatedCards,
        hasMore: res.hasMore,
        nextCursor: res.nextCursor,
      ));
    } catch (_) {
      emit(state.copyWith(isPrefetching: false));
    }
  }

  Future<void> _onSwipePass(SwipePassEvent event, Emitter<MarriageState> emit) async {
    final updatedCards = List<SwipeCardDto>.from(state.cards)..remove(event.card);
    final updatedUndo = List<SwipeCardDto>.from(state.undoStack)..add(event.card);

    emit(state.copyWith(cards: updatedCards, undoStack: updatedUndo));

    // Trigger prefetch if remaining cards are low (<= 3)
    if (updatedCards.length <= 3 && state.hasMore) {
      add(PrefetchDeckEvent());
    }

    try {
      await repository.pass(event.card.userId);
    } catch (e) {
      // Rollback on network failure
      final rollbackCards = [event.card, ...state.cards];
      emit(state.copyWith(cards: rollbackCards, errorMessage: "Failed to pass. Try again."));
    }
  }

  Future<void> _onSwipeLike(SwipeLikeEvent event, Emitter<MarriageState> emit) async {
    final updatedCards = List<SwipeCardDto>.from(state.cards)..remove(event.card);
    emit(state.copyWith(cards: updatedCards));

    if (updatedCards.length <= 3 && state.hasMore) {
      add(PrefetchDeckEvent());
    }

    try {
      final res = await repository.like(event.card.userId);
      if (res.isMatch) {
        emit(state.copyWith(matchTrigger: res));
      }
    } catch (e) {
      final rollbackCards = [event.card, ...state.cards];
      emit(state.copyWith(cards: rollbackCards, errorMessage: "Failed to send like."));
    }
  }

  Future<void> _onSwipeCompliment(SwipeComplimentEvent event, Emitter<MarriageState> emit) async {
    final updatedCards = List<SwipeCardDto>.from(state.cards)..remove(event.card);
    emit(state.copyWith(cards: updatedCards));

    if (updatedCards.length <= 3 && state.hasMore) {
      add(PrefetchDeckEvent());
    }

    try {
      final res = await repository.compliment(event.card.userId, event.text);
      if (res.isMatch) {
        emit(state.copyWith(matchTrigger: res));
      }
    } catch (e) {
      final rollbackCards = [event.card, ...state.cards];
      emit(state.copyWith(cards: rollbackCards, errorMessage: "Failed to send compliment."));
    }
  }

  Future<void> _onUndoSwipe(UndoSwipeEvent event, Emitter<MarriageState> emit) async {
    if (state.undoStack.isEmpty) return;

    try {
      final restoredCard = await repository.undo();
      final cardToRestore = restoredCard ?? state.undoStack.last;
      final updatedUndo = List<SwipeCardDto>.from(state.undoStack)..removeLast();
      final updatedCards = [cardToRestore, ...state.cards];

      emit(state.copyWith(cards: updatedCards, undoStack: updatedUndo));
    } catch (e) {
      emit(state.copyWith(errorMessage: "No passed profile to undo."));
    }
  }

  Future<void> _onBlockMember(BlockMemberEvent event, Emitter<MarriageState> emit) async {
    final updatedCards = List<SwipeCardDto>.from(state.cards)
      ..removeWhere((c) => c.userId == event.targetUserId);

    emit(state.copyWith(cards: updatedCards));

    try {
      await repository.block(event.targetUserId, reason: event.reason);
    } catch (_) {}
  }
}
```

---

### 4.4. "It's a Match!" Celebration Dialog Widget

```dart
import 'package:flutter/material.dart';

class MatchCelebrationDialog extends StatelessWidget {
  final MatchedUserDto matchedUser;
  final String conversationId;
  final VoidCallback onOpenChat;
  final VoidCallback onKeepSwiping;

  const MatchCelebrationDialog({
    Key? key,
    required this.matchedUser,
    required this.conversationId,
    required this.onOpenChat,
    required this.onKeepSwiping,
  }) : super(key: key);

  @override
  Widget build(BuildContext context) {
    return Dialog(
      backgroundColor: Colors.transparent,
      elevation: 0,
      child: Container(
        padding: const EdgeInsets.all(24),
        decoration: BoxDecoration(
          color: Colors.white,
          borderRadius: BorderRadius.circular(28),
          boxShadow: [
            BoxShadow(
              color: Colors.black.withOpacity(0.15),
              blurRadius: 20,
              offset: const Offset(0, 10),
            ),
          ],
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Text(
              "🎉 It's a Match!",
              style: TextStyle(fontSize: 26, fontWeight: FontWeight.bold, color: Color(0xFFD4AF37)),
            ),
            const SizedBox(height: 8),
            Text(
              "You and ${matchedUser.fullName} liked each other.",
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: 15, color: Colors.grey.shade600),
            ),
            const SizedBox(height: 24),
            CircleAvatar(
              radius: 54,
              backgroundColor: Colors.grey.shade200,
              backgroundImage: matchedUser.photoUrl != null
                  ? NetworkImage(matchedUser.photoUrl!)
                  : null,
              child: matchedUser.photoUrl == null
                  ? const Icon(Icons.person, size: 54, color: Colors.grey)
                  : null,
            ),
            const SizedBox(height: 12),
            Text(
              "${matchedUser.fullName}${matchedUser.age != null ? ', ${matchedUser.age}' : ''}",
              style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w600),
            ),
            const SizedBox(height: 28),
            SizedBox(
              width: double.infinity,
              height: 50,
              child: ElevatedButton.icon(
                style: ElevatedButton.styleFrom(
                  backgroundColor: const Color(0xFF008080),
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(25)),
                ),
                icon: const Icon(Icons.chat_bubble_outline, color: Colors.white),
                label: const Text(
                  "Send a Message",
                  style: TextStyle(color: Colors.white, fontSize: 16, fontWeight: FontWeight.bold),
                ),
                onPressed: onOpenChat,
              ),
            ),
            const SizedBox(height: 12),
            TextButton(
              onPressed: onKeepSwiping,
              child: Text(
                "Keep Swiping",
                style: TextStyle(color: Colors.grey.shade600, fontSize: 15),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
```

---

### 4.5. Compliment Bottom Sheet Modal

```dart
import 'package:flutter/material.dart';

class ComplimentBottomSheet extends StatefulWidget {
  final String partnerName;
  final Function(String) onSend;

  const ComplimentBottomSheet({
    Key? key,
    required this.partnerName,
    required this.onSend,
  }) : super(key: key);

  @override
  State<ComplimentBottomSheet> createState() => _ComplimentBottomSheetState();
}

class _ComplimentBottomSheetState extends State<ComplimentBottomSheet> {
  final TextEditingController _controller = TextEditingController();

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: EdgeInsets.only(
        bottom: MediaQuery.of(context).viewInsets.bottom,
        left: 20,
        right: 20,
        top: 20,
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            "Send a Compliment to ${widget.partnerName}",
            style: const TextStyle(fontSize: 18, fontWeight: FontWeight.bold),
          ),
          const SizedBox(height: 6),
          Text(
            "Start the conversation with a kind note. This will be sent as your first message.",
            style: TextStyle(fontSize: 13, color: Colors.grey.shade600),
          ),
          const SizedBox(height: 16),
          TextField(
            controller: _controller,
            maxLines: 4,
            maxLength: 300,
            autofocus: true,
            decoration: InputDecoration(
              hintText: "Salam! I really liked your bio and interests...",
              border: OutlineInputBorder(borderRadius: BorderRadius.circular(16)),
              focusedBorder: OutlineInputBorder(
                borderRadius: BorderRadius.circular(16),
                borderSide: const BorderSide(color: Color(0xFF008080), width: 2),
              ),
            ),
          ),
          const SizedBox(height: 12),
          SizedBox(
            width: double.infinity,
            height: 48,
            child: ElevatedButton(
              style: ElevatedButton.styleFrom(
                backgroundColor: const Color(0xFF008080),
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(24)),
              ),
              onPressed: () {
                final text = _controller.text.trim();
                if (text.isNotEmpty) {
                  Navigator.pop(context);
                  widget.onSend(text);
                }
              },
              child: const Text("Send Compliment", style: TextStyle(color: Colors.white, fontSize: 16)),
            ),
          ),
          const SizedBox(height: 20),
        ],
      ),
    );
  }
}
```

---

## 5. Verification Suite

Run this automated test suite anytime to re-verify the backend contracts:
```bash
node src/scripts/test-marriage-tab.js
```
**Outcome:** **53 Passed, 0 Failed.**
- Tested card payload enrichment
- Tested cursor prefetching
- Tested batch endpoints
- Tested `profileId` vs `userId` resolution
- Tested swipe pass, undo, compliment, like
- Tested mutual match payload
- Tested match `type: "marriage"`
- Tested block idempotency and unblocking
- Tested deep merge on nested `PATCH /profile/me`
- Tested location coordinates and distance filters

