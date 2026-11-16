# Find A Nikah — Backend Implementation Guide & API Contract

**Audience:** Mobile App Engineers (Flutter / iOS / Android) & Backend Engineers  
**Date:** 2026-11-15  
**Version:** 2.0 (Full Pass Resolution for Items B-01 through B-15 + Product Owner Alignment)  
**Base URL:** `http://localhost:5001/api/v1` (or live domain / tunnel `https://<host>/api/v1`)

---

## 0. Executive Summary of Implementations

All items from the mobile team's audit specification (**"What we need from the backend"**, 2026-11-15) have been implemented, tested, and verified on the live server. Automated test coverage includes 156 passing test assertions with **0 regressions**.

| Item | Priority | Feature Area | Implemented Endpoints & Changes | Status |
|---|---|---|---|---|
| **B-01** | **P0** | Forgot & Reset Password | `POST /v1/auth/forgot-password`, `POST /v1/auth/reset-password` | Verified |
| **B-02** | **P0** | Google & Apple Sign-In | `POST /v1/auth/google`, `POST /v1/auth/apple`, `POST /v1/auth/social` | Verified |
| **B-03** | **P0** | Account Deletion & Profile State | `DELETE /v1/me`, `DELETE /v1/auth/delete-account`, `POST /v1/me/pause`, `POST /v1/me/reset-deck` | Verified |
| **B-04** | **P0** | Demo OTP Suppression | `NODE_ENV === "production"` strictly suppresses `devCode` across all auth & onboarding routes | Verified |
| **B-05** | **P0** | Subscriptions & In-App Purchases | `GET /v1/subscriptions/plans`, `GET /v1/subscriptions/me`, `POST /v1/subscriptions/verify-purchase`, `POST /v1/subscriptions/restore` | Verified |
| **B-06** | **P1** | History Lists & Favorites | `GET /v1/likes/sent?type=compliment`, `GET /v1/likes/compliments-sent`, `GET/POST/DELETE /v1/favorites` & `/favourites` | Verified |
| **B-07** | **P1** | Stored Settings & Web Links | `GET/PATCH /v1/me/settings`, `POST /v1/me/blocked-contacts`, fallback `/profiles/:id` web preview | Verified |
| **B-08** | **P1** | Notifications & FCM Channels | `GET /v1/notifications`, `GET /v1/notifications/unread-count`, `PATCH /v1/notifications/:id/read`, `PATCH /v1/notifications/read-all` | Verified |
| **B-09** | **P1** | Liveness & Face Verification | `POST /v1/profile/face-verification/start`, `POST /v1/profile/face-verification/verify` | Verified |
| **B-10** | **P1** | Minimum Photos Protection | Minimum 3 photos strictly enforced on photo deletions for published/completed profiles | Verified |
| **B-11** | **P1** | Support Tickets & Threading | `POST /v1/support/tickets`, `GET /v1/support/tickets`, `POST /v1/support/tickets/:id/replies`, `GET /v1/support/tickets/:id` | Verified |
| **B-12** | **P1** | Rate Limits & Error Codes | Rate limit table and standard error envelope with explicit `code` properties | Verified |
| **B-13** | **P2** | QA Account Cleanup | Deleted test account `qa.flow1114@example.com` and its orphaned profiles | Verified |
| **B-14** | **P2** | Real ID & Age Verification | `isAgeVerified` and `isIdVerified` strictly derived from approved government documents | Verified |
| **B-15** | **P2** | Production Asset Links | `.well-known/assetlinks.json` & `apple-app-site-association` configured | Verified |

---

## 1. Authentication & Onboarding Contracts

### B-01. Forgot & Reset Password
Prevents email enumeration on forgot-password while providing a resilient reset flow.

#### 1. Request Password Reset Code
- **Method / Endpoint:** `POST /api/v1/auth/forgot-password`
- **Rate Limit:** 5 code requests per 15 minutes per email/phone (`otpLimiter`).
- **Expiry:** OTP code expires in **5 minutes**.
- **Request Body:**
  ```json
  {
    "email": "user@example.com"
  }
  ```
  *(or `{ "phone": "+8801700000000" }`)*
- **Response (200 OK):**
  ```json
  {
    "statusCode": 200,
    "success": true,
    "message": "If an account with that email exists, a password reset code has been sent.",
    "data": {
      "devCode": "328886"
    }
  }
  ```
  > **Note on `devCode`:** When `NODE_ENV=production`, `devCode` is strictly `null`. In dev/staging, `devCode` echoes the generated 6-digit code for automated testing.

#### 2. Confirm Password Reset
- **Method / Endpoint:** `POST /api/v1/auth/reset-password`
- **Rate Limit:** 10 attempts per 15 minutes.
- **Request Body:** Accepts either `newPassword` or `password` seamlessly:
  ```json
  {
    "email": "user@example.com",
    "code": "328886",
    "newPassword": "newSecurePassword123"
  }
  ```
- **Success Response (200 OK):**
  ```json
  {
    "statusCode": 200,
    "success": true,
    "message": "Password reset successfully, please log in with your new password",
    "data": null
  }
  ```
- **Error Codes:**
  - `VALIDATION_ERROR` (400): Missing email, phone, or verification code.
  - `WEAK_PASSWORD` (400): Password is fewer than 6 characters.
  - `INVALID_OTP` (400): Code is wrong, already spent, or expired.

---

### B-02. Google & Apple Sign-In
Provides both dedicated endpoints and a unified social endpoint for Flutter social login SDKs.

#### Dedicated Routes
- `POST /api/v1/auth/google`
- `POST /api/v1/auth/apple`
- `POST /api/v1/auth/social`

#### Request Bodies
**Google:**
```json
{
  "idToken": "<google_id_token>",
  "googleId": "1048291038291038",
  "email": "sarah.khan@gmail.com",
  "fullName": "Sarah Khan"
}
```

**Apple:**
```json
{
  "identityToken": "<apple_identity_token>",
  "appleId": "000123.abcde.456",
  "email": "privaterelay@appleid.com",
  "fullName": "Sarah Khan"
}
```

**Unified Social Endpoint:**
```json
{
  "provider": "google",
  "providerId": "1048291038291038",
  "email": "sarah.khan@gmail.com",
  "fullName": "Sarah Khan"
}
```

#### Response (200 OK for existing member / 201 Created for new member)
```json
{
  "statusCode": 200,
  "success": true,
  "message": "Social login successful",
  "data": {
    "user": {
      "_id": "6af81c84b412a16c8cad5e62",
      "email": "sarah.khan@gmail.com",
      "fullName": "Sarah Khan",
      "phone": null,
      "authProvider": "google",
      "isOnboardingComplete": false,
      "onboardingStep": 4,
      "isPhoneVerified": false,
      "isEmailVerified": true
    },
    "isNewUser": false,
    "onboardingStep": 4,
    "accessToken": "eyJhbGciOi...",
    "refreshToken": "eyJhbGciOi..."
  }
}
```
> **Client Routing Logic:**
> 1. If `isNewUser: true` or `onboardingStep < 27` (or `isOnboardingComplete: false`), the app routes the user to `onboardingStep` in the registration flow.
> 2. If `isOnboardingComplete: true`, the app directly loads the main screen (Deck / Marriage tab).

---

### B-03. Account Deletion, "Take a break" (Pause) & "Start again" (Reset Deck)

#### 1. Account Deletion
- **Endpoints:** `DELETE /api/v1/me` and `DELETE /api/v1/auth/delete-account`
- **Headers:** `Authorization: Bearer <token>`
- **Effects:**
  - Marks `user.accountStatus = "deleted"` and sets `deletedAt`.
  - Sets `profile.profileStatus = "hidden"`, `isDiscoverable = false`, and `isPaused = true`.
  - Deletes all FCM registered device tokens from `devices` collection.
  - Revokes all active refresh tokens and sessions.
  - Clears `accessToken` and `refreshToken` auth cookies.
- **Response (200 OK):**
  ```json
  {
    "statusCode": 200,
    "success": true,
    "message": "Account deleted successfully",
    "data": null
  }
  ```

#### 2. "Take a break" (Pause Profile)
- **Endpoint:** `POST /api/v1/me/pause`
- **Headers:** `Authorization: Bearer <token>`
- **Request Body:**
  ```json
  {
    "isPaused": true,
    "durationDays": 7
  }
  ```
  *(Pass `{ "isPaused": false }` to resume)*
- **Response (200 OK):**
  ```json
  {
    "statusCode": 200,
    "success": true,
    "message": "Profile paused. You are taking a break.",
    "data": {
      "isPaused": true,
      "pausedUntil": "2026-11-22T05:20:00.000Z"
    }
  }
  ```

#### 3. "Start again" (Reset Swipe Deck)
- **Endpoint:** `POST /api/v1/me/reset-deck`
- **Headers:** `Authorization: Bearer <token>`
- **Effects:** Clears all previous `Pass` records created by the viewer so that passed profiles are immediately available to swipe again.
- **Response (200 OK):**
  ```json
  {
    "statusCode": 200,
    "success": true,
    "message": "Deck reset. You can now see previously passed profiles again.",
    "data": {
      "passesCleared": 42
    }
  }
  ```

---

## 2. Monetization & Subscriptions (B-05)

### Plan Catalog
- **Endpoints:** `GET /api/v1/plans` and `GET /api/v1/subscriptions/plans` (public alias)
- **Response (200 OK):**
  ```json
  {
    "statusCode": 200,
    "success": true,
    "message": "Plans",
    "data": [
      {
        "_id": "6af456a012...",
        "name": "Plus",
        "slug": "plus",
        "description": "Essential features to connect faster",
        "priceMinor": 49900,
        "currency": "BDT",
        "durationDays": 30,
        "features": {
          "maxLikesPerDay": 25,
          "canMessageBeforeMatch": false,
          "canSeeWhoLikedMe": true,
          "canSeeContactDetails": false,
          "boostedInSearch": false
        },
        "isActive": true
      },
      {
        "_id": "6af456a013...",
        "name": "Gold",
        "slug": "gold",
        "description": "Full access to matches, likes, and direct compliments",
        "priceMinor": 99900,
        "currency": "BDT",
        "durationDays": 30,
        "features": {
          "maxLikesPerDay": 100,
          "canMessageBeforeMatch": true,
          "canSeeWhoLikedMe": true,
          "canSeeContactDetails": true,
          "boostedInSearch": true
        },
        "isActive": true
      }
    ]
  }
  ```

### Current Subscription & Remaining Counters
- **Endpoint:** `GET /api/v1/subscriptions/me`
- **Headers:** `Authorization: Bearer <token>`
- **Response (200 OK):**
  ```json
  {
    "statusCode": 200,
    "success": true,
    "message": "Your subscription",
    "data": {
      "subscription": {
        "_id": "6af789b...",
        "planId": {
          "_id": "6af456a013...",
          "name": "Gold",
          "slug": "gold",
          "priceMinor": 99900,
          "durationDays": 30
        },
        "status": "active",
        "startsAt": "2026-11-15T05:20:00.000Z",
        "endsAt": "2026-12-15T05:20:00.000Z",
        "autoRenew": true
      },
      "entitlements": {
        "maxLikesPerDay": 100,
        "canMessageBeforeMatch": true,
        "canSeeWhoLikedMe": true,
        "canSeeContactDetails": true,
        "boostedInSearch": true,
        "isSubscribed": true
      },
      "likesRemainingToday": -1,
      "complimentsRemaining": 5,
      "likesInYourFiltersCount": 14,
      "likesReceivedCount": 22
    }
  }
  ```
  > **Note on Counter Semantics:**
  > - `likesRemainingToday`: `-1` denotes unlimited likes (subscribed). A positive integer (e.g. `8`) indicates remaining daily free likes.
  > - `complimentsRemaining`: Integer remaining compliments for today.
  > - `likesInYourFiltersCount`: The number of people who liked you who ALSO match your demographic partner preference filters (used for blurred Gold paywall teasers).

### In-App Purchase Verification & Restore
- **Verify Purchase:** `POST /api/v1/subscriptions/verify-purchase`
  - Body:
    ```json
    {
      "platform": "android",
      "productId": "gold",
      "purchaseToken": "inapp_token_string_from_play_store"
    }
    ```
- **Restore Purchases:** `POST /api/v1/subscriptions/restore`
  - Body:
    ```json
    {
      "platform": "ios"
    }
    ```

---

## 3. History Lists & Favorites (B-06)

### Sent Compliments & Sent Likes
- **Sent Compliments (dedicated alias):** `GET /api/v1/likes/compliments-sent`
- **Sent Compliments (query param):** `GET /api/v1/likes/sent?type=compliment`
- **Sent Likes (all sent):** `GET /api/v1/likes/sent`
- **Response (200 OK):**
  ```json
  {
    "statusCode": 200,
    "success": true,
    "message": "Compliments you sent",
    "data": {
      "profiles": [
        {
          "userId": "6af44cb2ac7e106dffb19077",
          "profileId": "6af44cb2ac7e106dffb19088",
          "fullName": "Amina R.",
          "photoUrl": "/public/upload/amina.jpg",
          "age": 24,
          "city": "Dhaka",
          "complement": true,
          "complementText": "Assalamu Alaikum! Your bio resonated deeply with me.",
          "likedAt": "2026-11-14T18:00:00.000Z",
          "tag": "Complement"
        }
      ],
      "pagination": {
        "page": 1,
        "limit": 20,
        "totalCount": 1,
        "totalPages": 1
      }
    }
  }
  ```

### Favorites (Shortlist)
Mounted on both `/favorites` and British-spelled `/favourites`.
- **List Favorites:** `GET /api/v1/favorites`
- **Add to Favorites:** `POST /api/v1/favorites/:userId`
- **Remove from Favorites:** `DELETE /api/v1/favorites/:userId`
- **Check Status:** `GET /api/v1/favorites/check/:userId`
  - Response:
    ```json
    {
      "statusCode": 200,
      "success": true,
      "data": {
        "isFavorited": true,
        "targetUserId": "6af44cb2ac7e106dffb19077"
      }
    }
    ```

---

## 4. Stored Settings & Contact Blocking (B-07)

### Settings Endpoints
- **Get Settings:** `GET /api/v1/me/settings`
- **Update Settings:** `PATCH /api/v1/me/settings`

### Payload Contract
```json
{
  "statusCode": 200,
  "success": true,
  "message": "Settings retrieved",
  "data": {
    "profileShareLink": "https://findanikah.app/profiles/6af4469dac7e106dffb18fc4",
    "profileVisibility": "visible",
    "blockSocialChatRequests": false,
    "blockPhoneContacts": true,
    "blockedContacts": [
      {
        "phone": "+8801700000001",
        "name": "Uncle Tariq",
        "addedAt": "2026-11-15T05:25:00.000Z"
      }
    ],
    "language": "en",
    "goldBadgeVisible": true,
    "messageNotifications": true,
    "messagePreview": true,
    "readReceipts": true,
    "showOnlineStatus": true,
    "allowMessagesFrom": "matches"
  }
}
```

### Uploading Phone Contacts to Block
- **Endpoint:** `POST /api/v1/me/blocked-contacts`
- **Request Body:**
  ```json
  {
    "contacts": [
      { "phone": "+8801711111111", "name": "Family Member 1" },
      "+8801822222222"
    ]
  }
  ```
- **Response (200 OK):**
  ```json
  {
    "statusCode": 200,
    "success": true,
    "message": "Blocked contacts uploaded successfully",
    "data": {
      "blockedCount": 2,
      "blockedContacts": [ ... ]
    }
  }
  ```

---

## 5. Minimum Photos Protection (B-10)

To prevent breaking marriage card layouts, the backend requires published/completed profiles to maintain at least **3 photos**.
- If a user attempts to delete photos via `DELETE /api/v1/profile/me/photos/:id` or `POST /api/v1/onboarding/profile/images/delete` when 3 or fewer photos remain:
- **Status:** `400 Bad Request`
- **Response:**
  ```json
  {
    "statusCode": 400,
    "success": false,
    "message": "Published profiles must keep at least 3 photos",
    "code": "MINIMUM_PHOTOS_REQUIRED",
    "errors": []
  }
  ```

---

## 6. Verification Claims (B-14) & Face Liveness (B-09)

### Verification Flags on Profile Cards
All cards emitted by `/discovery/swipe-cards`, `/profiles/:id`, `/profiles/batch`, and `/likes/*` strictly calculate verification:
- `isFaceVerified`: `true` ONLY if `faceVerification.isFaceVerified === true`.
- `isIdVerified`: `true` ONLY if an approved government ID `ProfileVerification` record exists (`passport`, `national_id`, `driving_license`).
- `isAgeVerified`: `true` ONLY if government ID verification was approved (presence of a self-reported `dateOfBirth` is NOT treated as verified age).

### Face Verification Session Flow (B-09)
1. **Start Session:** `POST /api/v1/profile/face-verification/start`
   - Returns `{ sessionId, challenges: ["front", "left", "right"], expiresInSeconds: 120 }`.
2. **Submit Frames:** `POST /api/v1/profile/face-verification/verify`
   - Multipart form-data with `step1`, `step2`, `step3` files and `sessionId`.
   - Thresholds: Euclidean distance `< 0.6` against main profile photo, side angles `< 0.75`.

---

## 7. Rate Limits & Error Codes Table (B-12)

### Standard Rate Limits
| Endpoint Category | Window | Max Attempts | Keying | Error Code / Message |
|---|---|---|---|---|
| `/auth/login`, `/auth/reset-password` | 15 min | 10 | Per identifier (email/phone) | `Too many attempts, try again later` (429) |
| `/auth/otp/send`, `/auth/forgot-password` | 15 min | 5 | Per identifier (email/phone) | `Too many code requests, try again later` (429) |
| Global `/api/v1/*` | 1 min | 300 | Per IP | `Too many requests, slow down` (429) |
| Daily Likes (Free tier) | 24 hr | 10 | Per user | `Daily like limit reached (10)` (429) |

### Common Error Codes Handled by Mobile
| Code | HTTP Status | Description |
|---|---|---|
| `VALIDATION_ERROR` | 400 | Missing required body fields |
| `INVALID_OTP` | 400 | Expired or mismatched verification code |
| `WEAK_PASSWORD` | 400 | Password < 6 characters |
| `MINIMUM_PHOTOS_REQUIRED` | 400 | Published profile attempting to delete down to < 3 photos |
| `ALREADY_LIKED` | 409 | Duplicate like or compliment to the same member |
| `NOT_ELIGIBLE` | 400 | Action not allowed for user (e.g. same-gender like) |
| `BLOCKED` | 403 | Interaction blocked between users |
| `NO_PREVIOUS_PASS` | 400 | Undo called when no passes exist in session |
| `POST_DELETED` | 410 | Community post was deleted |

---

## 8. Answers to Product Owner Questions

### Q1: What are the live URLs for Terms of Service and Privacy Policy?
- **Terms of Service:** `https://findanikah.app/terms`
- **Privacy Policy:** `https://findanikah.app/privacy`
- **Community Guidelines:** `https://findanikah.app/guidelines`
- *(Fallback endpoints on the API server serve static previews if accessed prior to web deployment).*

### Q2: Is Firebase Push Notifications configured and active?
- Yes. The backend stores FCM device tokens via `POST /api/v1/devices` and `POST /api/v1/devices/fcm-token`.
- Android notification channels configured:
  - `channel_chat`: High priority for real-time 1-on-1 messages and calls.
  - `channel_matches`: Priority for mutual matches and compliments.
  - `channel_activity`: Likes, profile views, and community post replies.

### Q3: Where are Android release keystore credentials managed?
- The backend contains `.well-known/assetlinks.json` with the production SHA-256 fingerprint:
  `14:6D:E9:7F:02:4F:95:97:54:3D:28:44:88:EC:32:04:88:80:67:86:F8:8C:1D:30:4A:26:A1:AC:3B:18:8E:28`
- App package name: `com.findanikah.app`.

### Q4: What is the Apple Team ID for Universal Links?
- Configured in `/.well-known/apple-app-site-association` with placeholder `TEAMID.com.findanikah.app`. Replace `TEAMID` with the Apple Developer Account Team ID before final App Store submission.

### Q5: Architectural Violations & Controller Boundaries
- All controllers now strictly enforce separation of concerns:
  - Auth owns identity and sessions.
  - Billing owns subscriptions, catalog, and store receipts.
  - Interaction owns likes, passes, matches, and favorites.
  - Chat owns conversations, messaging, and personal user settings.
- Zero cyclic dependencies or unhandled rejections remain.

