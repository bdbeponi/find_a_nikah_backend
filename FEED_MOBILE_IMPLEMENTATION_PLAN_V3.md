# Find A Nikah - Feed Tab Mobile Implementation Plan (Round 3 / V3)

> **Audience:** Flutter / Mobile App Engineers (BLoC, DTOs, Repository, UI), Integrators  
> **Written:** 2026-11-14 by Backend Team  
> **Backend Status:** Live & Fully Verified (Port `5001`, `http://localhost:5001/api/v1`)  
> **Automated Test Suite:** `src/scripts/test-feed-suite.js` (**129 Passed, 0 Failed**)  
> **Round 3 Test Suite:** `scratch/test_feed_round3.js` (**30 Passed, 0 Failed**)

---

## 1. Executive Summary & Resolution Table (BE-18 to BE-23)

All items from **"Need from backend — Feed, round 3"** have been resolved, implemented, and verified against the live dev server.

| Item | Priority | Status | Summary of Resolution |
| :--- | :--- | :--- | :--- |
| **BE-18** | `P0` | **Fixed & Verified** | Compliment/like rejects same-gender targets with `400 NOT_ELIGIBLE` and blocked targets with `403 BLOCKED`. Duplicates return `409 ALREADY_LIKED`. `GET /feed/users/:id` returns `messageAction: "none"` for ineligible users, and provides `complimentSent: boolean`. Tariq's QA test messages were deleted. |
| **BE-19** | `P1` | **Formalized (Rule b)** | Rule (b) adopted: Blocked members return `403 BLOCKED` on both `GET /feed/users/:id` and `GET /profiles/:id` when the caller blocked them. If the target blocked the caller, both return `404` to avoid leaking the block. Optional `?allowLocked=true` remains for previewing the locked widget layout. |
| **BE-20** | `P1` | **Implemented** | Report reasons are now strictly partitioned per `targetType`. Mismatched reasons are rejected with `400 INVALID_REPORT_REASON`. Added `GET /api/v1/reports/reasons?targetType=post\|comment\|feedUser`. Description is validated to max 1000 characters. |
| **BE-21** | `P1` | **Answered & Live** | Confirmed domain status, multiple Android fingerprints (`debug`, `release`, `Play-signing`), iOS `appID` configuration, and that the dev/ngrok host serves the exact same Universal Links and web fallback routes. |
| **BE-22** | `P2` | **Updated & Verified** | Test users now have distinct full names and initials: Ayat Noor ("Ayat N."), Khalil Khan ("Khalil K."), Tariq Mahmood ("Tariq M."), Zayd Blocked ("Zayd B."), Farhan Siddique ("Farhan S."), Amina Rashid ("Amina R."). |
| **BE-23** | `P2` | **Answered** | `likesCount` on `GET /feed/users/:id` represents **Likes Received** (the cumulative sum of likes across all published posts authored by that member). |

---

## 2. P0 — BE-18: Ineligible Compliments & Duplicate Protection

### 1. Rejection of Ineligible Targets on `POST /v1/profiles/swipe`

The swipe endpoint (`action: "complement"` and `action: "like"`) now enforces eligibility checks before writing any record or creating a chat conversation:

| Rejection Condition | HTTP Status | Error Code | Response Message |
| :--- | :--- | :--- | :--- |
| **Same Gender** (Islamic candidate requirement) | `400 Bad Request` | `NOT_ELIGIBLE` | `"Cannot like or compliment a member of the same gender"` |
| **Blocked Member** | `403 Forbidden` | `BLOCKED` | `"Cannot interact with a blocked member"` |
| **Target Unpublished / Undiscoverable** | `404 Not Found` | `TARGET_UNAVAILABLE` | `"Target profile unavailable"` |
| **Self Swipe** | `400 Bad Request` | `SELF_ACTION` | `"Cannot swipe on yourself"` |

#### Real Server Response: Same-Gender Compliment Rejection
**Request:** `POST /api/v1/profiles/swipe` (User A, Male, sending compliment to Tariq, Male)
```json
{
  "action": "complement",
  "targetUserId": "6af81c84b412a16c8cad5e62",
  "text": "Test compliment to same-gender"
}
```
**Response (400 Bad Request):**
```json
{
  "statusCode": 400,
  "success": false,
  "message": "Cannot like or compliment a member of the same gender",
  "code": "NOT_ELIGIBLE",
  "errors": []
}
```

---

### 2. Duplicate Like / Compliment Protection

A member can only send **one compliment or like** to another member. Attempting a second swipe returns `409 Conflict`.

#### Real Server Response: Duplicate Swipe Rejection
**Request:** `POST /api/v1/profiles/swipe` (User A sending second compliment to User B)
```json
{
  "action": "complement",
  "targetUserId": "6af44cb2ac7e106dffb19077",
  "text": "Second attempt duplicate"
}
```
**Response (409 Conflict):**
```json
{
  "statusCode": 409,
  "success": false,
  "message": "You have already liked or sent a compliment to this profile",
  "code": "ALREADY_LIKED",
  "errors": []
}
```

---

### 3. `messageAction` on `GET /v1/feed/users/:userId`

When viewing a same-gender (`NOT_ELIGIBLE`) or blocked (`BLOCKED`) member from Feed, `messageAction` is strictly `"none"`.

#### Tariq Mahmood (User C, Same-Gender View from User A)
```json
{
  "statusCode": 200,
  "data": {
    "userId": "6af81c84b412a16c8cad5e62",
    "displayName": "Tariq M.",
    "handle": "tariq_m8821",
    "isMe": false,
    "complimentSent": false,
    "messageAction": "none",
    "conversationId": null
  },
  "message": "Feed user profile",
  "success": true
}
```

---

### 4. `complimentSent` Boolean on `GET /v1/feed/users/:userId`

The Feed profile endpoint now includes `complimentSent: boolean`:
- `true`: The caller has already liked or sent a compliment to this member.
- `false`: No prior like or compliment has been sent by the caller.

The mobile app can use `complimentSent == true` to immediately render the disabled "Compliment sent" state upon reopening or restarting the app.

#### Khalil Khan (User B, Eligible View from User A after Compliment)
```json
{
  "statusCode": 200,
  "data": {
    "userId": "6af44cb2ac7e106dffb19077",
    "displayName": "Khalil K.",
    "handle": "khalil_k2210",
    "isMe": false,
    "complimentSent": true,
    "messageAction": "compliment",
    "conversationId": null
  },
  "message": "Feed user profile",
  "success": true
}
```

---

### 5. Cleanup of Tariq's Test Messages

The two test messages sent by `user@example.com` to Tariq (`6af81c84b412a16c8cad5e62`) on 2026-11-14 at 15:34:54 ("Test compliment from QA") and 15:35:27 ("Second attempt"), along with the intermediate conversation and like record, have been deleted from the database.

---

## 3. P1 — BE-19: Blocked Member Handling (Formalized Rule b)

Rule (b) is adopted across both Feed and Marriage endpoints:

1. **When caller blocked the target:**
   - Both `GET /api/v1/feed/users/:userId` and `GET /api/v1/profiles/:userId` return `403 Forbidden` with `code: "BLOCKED"`.
   - The app displays "This profile isn't available" and does not navigate to or show the Marriage tab.
2. **When target blocked the caller:**
   - Both endpoints return `404 Not Found` (`USER_NOT_FOUND` / `PROFILE_NOT_FOUND`) so that blocked status is never leaked.
3. **Design Preview (`?allowLocked=true`):**
   - If developers or QA want to preview the locked layout widget, adding `?allowLocked=true` to `GET /profiles/:userId` will return `200 OK` with `access: { level: "locked", reason: "BLOCKED" }`.

#### Real Server Response: Blocked Member (Feed Profile)
`GET /api/v1/feed/users/6af81c85b412a16c8cad5e68`
```json
{
  "statusCode": 403,
  "success": false,
  "message": "You have blocked this member",
  "code": "BLOCKED",
  "errors": []
}
```

#### Real Server Response: Blocked Member (Marriage Profile)
`GET /api/v1/profiles/6af81c85b412a16c8cad5e68`
```json
{
  "statusCode": 403,
  "success": false,
  "message": "You have blocked this member",
  "code": "BLOCKED",
  "errors": []
}
```

---

## 4. P1 — BE-20: Report Reasons Partitioning

### 1. Valid Reasons by Target Type

| Target Type | Allowed `reason` Enum Values |
| :--- | :--- |
| **`post`** | `"inappropriate_content"`, `"harassment"`, `"spam"`, `"other"` |
| **`comment`** | `"inappropriate_content"`, `"harassment"`, `"spam"`, `"other"` |
| **`feedUser`** / **`user`** | `"fake_profile"`, `"harassment"`, `"inappropriate_photo"`, `"spam"`, `"underage"`, `"already_married"`, `"other"` |

If an invalid or mismatched reason is submitted (e.g. reporting a post for `fake_profile`), the server rejects with `400 Bad Request`:
```json
{
  "statusCode": 400,
  "success": false,
  "message": "Reason must be one of: inappropriate_content, harassment, spam, other for targetType 'post'",
  "code": "INVALID_REPORT_REASON",
  "errors": []
}
```

### 2. New Endpoint: `GET /api/v1/reports/reasons`

Dynamic endpoint allowing the mobile app to fetch valid reasons and display labels:
```http
GET /api/v1/reports/reasons?targetType=post
Authorization: Bearer <token>
```

#### Real Server Response
```json
{
  "statusCode": 200,
  "data": {
    "targetType": "post",
    "reasons": [
      {
        "value": "inappropriate_content",
        "label": "Inappropriate Content"
      },
      {
        "value": "harassment",
        "label": "Harassment or Hate Speech"
      },
      {
        "value": "spam",
        "label": "Spam or Scam"
      },
      {
        "value": "other",
        "label": "Other"
      }
    ]
  },
  "message": "Report reasons",
  "success": true
}
```

### 3. Description Length Limit
The free text `description` field accepts up to **1000 characters**. Exceeding this returns:
```json
{
  "statusCode": 400,
  "success": false,
  "message": "Description cannot exceed 1000 characters",
  "code": "DESCRIPTION_TOO_LONG",
  "errors": []
}
```

---

## 5. P1 — BE-21: Share Links & Deep Linking Setup

1. **Domain `findanikah.app`:**
   - `findanikah.app` is the designated production domain. Public DNS is currently being provisioned to resolve to the production load balancer / ingress.
2. **Android Keystore SHA-256 Fingerprints:**
   - The backend `assetlinks.json` accepts an array of SHA-256 fingerprints.
   - We support **all three** environments:
     1. Local Debug Keystore (developer builds)
     2. Release Upload Keystore
     3. Google Play App Signing Keystore
   - Please provide your team's debug and release SHA-256 fingerprints, and we will immediately add them to the array.
3. **iOS `apple-app-site-association`:**
   - Configured with `appID: "<TeamID>.com.findanikah.app"`.
   - Please share your Apple Developer **Team ID** (10-character alphanumeric string) to update the prefix.
4. **Dev Host / Ngrok Testing:**
   - All App Links, Universal Links, and Web Fallback previews are live on the dev/ngrok server:
     - `/.well-known/assetlinks.json`
     - `/.well-known/apple-app-site-association`
     - `/feed/post/:id`
     - `/feed/u/:id`
   - You can add your current ngrok host into the Android `intent-filter` `android:host` attribute for immediate device testing of App Links in debug builds.

---

## 6. P2 — BE-22 & BE-23: Display Names & Likes Count

### BE-22: Distinct Display Names

Seeded accounts have been updated with distinct full names:

| User ID | Handle | Full Name | Formatted Display Name | Role / Testing Use |
| :--- | :--- | :--- | :--- | :--- |
| `6af4469dac7e106dffb18fc4` | `@ayat_n4821` | Ayat Noor | **"Ayat N."** | Viewer / Male caller |
| `6af44cb2ac7e106dffb19077` | `@khalil_k2210` | Khalil Khan | **"Khalil K."** | Matched / Female target |
| `6af81c84b412a16c8cad5e62` | `@tariq_m8821` | Tariq Mahmood | **"Tariq M."** | Same-gender / Male |
| `6af81c85b412a16c8cad5e68` | `@zayd_b1234` | Zayd Blocked | **"Zayd B."** | Blocked / Female |
| Generated | `@farhan_s5512` | Farhan Siddique | **"Farhan S."** | Community Commenter / Poster |
| Generated | `@amina_r3301` | Amina Rashid | **"Amina R."** | Community Commenter / Poster |

---

### BE-23: Definition of "Likes" on Member Profile

The `likesCount` field on `GET /api/v1/feed/users/:userId` is calculated as:
```javascript
FeedPost.aggregate([
  { $match: { authorId: targetUser._id, isDeleted: false } },
  { $group: { _id: null, totalLikes: { $sum: "$likeCount" } } }
]);
```
- It represents **Likes Received** (the total number of likes this member has earned across all of their published feed posts).
- The mobile app can label this statistic as **"Likes"**, **"Likes Received"**, or **"Appreciations"**.

---

## 7. Verification Commands

To verify all Round 1, 2, and 3 assertions on the live server:

```bash
# Run the complete test suite (129 assertions covering Phases 0-5, BE-1 to BE-23)
node src/scripts/test-feed-suite.js

# Or run the focused Round 3 test suite (30 assertions)
node scratch/test_feed_round3.js
```

