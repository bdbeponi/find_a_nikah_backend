# Currently Available: implementation

**Status:** implemented on the backend, 2026-11-17. Replies to the mobile requirement "Explore > Currently available".
**Endpoint:** `GET /api/v1/profiles/feed/currently-available` (also reachable under `/api/v1/discovery/...`)

## What it does

Returns members who have at least one free chat slot, **nearest to the viewer first, then farther out**. There is no radius cutoff: distance only orders the list. It is a list only. Who may chat with these members is a later step (see "Not done yet").

## Request

```
GET /api/v1/profiles/feed/currently-available?page=1&limit=12&latitude=23.81&longitude=90.41
Authorization: Bearer <token>
```

| Param | Default | Notes |
|---|---|---|
| `page` | 1 | |
| `limit` | 12 | maximum 100 (shared pagination helper), the app asks for 12 |
| `latitude`, `longitude` | viewer's profile location | send both, or neither. Live device coordinates win over the saved profile location |

## Response

Same wrapper and card shape as `/feed/near-you`. No new parsing in the app.

```json
{
  "statusCode": 200,
  "success": true,
  "message": "Currently available",
  "data": {
    "profiles": [
      {
        "userId": "...", "profileId": "...", "fullName": "...",
        "isVerified": true, "lastActiveAt": "2026-11-17T04:58:54.368Z",
        "gender": "female", "photoUrl": "/public/upload/x.jpg", "images": ["..."],
        "age": 26, "dateOfBirth": "...", "maritalStatus": "never_married",
        "professionTitle": "...", "educationLevel": "...", "religion": "islam",
        "faith": ["..."], "city": "Dhaka", "country": "Bangladesh",
        "distanceKm": 12.5, "completeness": 90, "publishedAt": "..."
      }
    ],
    "pagination": { "currentPage": 1, "limit": 12, "totalPages": 3, "totalCount": 30, "hasNext": true, "hasPrev": false },
    "tag": "Currently Available",
    "viewerCoordinates": { "latitude": 23.81, "longitude": 90.41 }
  }
}
```

- `distanceKm` is `null` when the viewer or the member has no coordinates.
- `viewerCoordinates` is `null` when the server had no location for the viewer. The app can use that to ask for location permission.
- Empty result is `200` with `profiles: []` and `totalCount: 0`, never `404`.
- No token gives `401`.

## Who is included

A member is listed when **all** of these hold:

1. **Free slot.** Their active conversations are below their limit. Active means they are in `participants` and not in `archivedBy`. The limit is 10 with an active Gold subscription (`endsAt` in the future), otherwise 5. This is the same rule as `chat.controllers.js` (which throws `CHAT_LIMIT` when a chat starts).
2. Opposite gender to the viewer.
3. Same religion as the viewer (when the viewer's profile has one).
4. Profile is `published` and `isDiscoverable: true`.
5. Account is active and `lastActiveAt` is within the last 7 days.
6. Not the viewer, and not blocked in either direction.
7. Not already passed by the viewer, and the viewer has no conversation with them.

## Ordering

1. `distanceKm` ascending (nearest first).
2. Members with unknown distance go last.
3. Ties: most recently active first.

If the viewer has no coordinates at all, every distance is unknown, so the list is ordered by most recent activity.

## How it works (backend)

Code: `getCurrentlyAvailable` in `src/controllers/discovery.controllers.js`. Route registered in `src/routes/discovery.routes.js` next to the other `/feed/*` routes, above `/:userId`.

1. Resolve the viewer's gender and coordinates (query params, else profile location).
2. Build the exclusion set: blocks, the viewer, passes, and members the viewer already chats with.
3. Load active users of the target gender seen in the last 7 days, then their published, discoverable profiles (same religion).
4. Count each candidate's active conversations with one aggregate, and fetch which candidates have an active Gold subscription. Keep those under their limit.
5. Compute distance (`calculateDistanceKm`), sort, slice for the page.
6. Build the cards with `toCards` and add `distanceKm`.

No schema change and no new index. `participants` and `accountStatus + lastActiveAt` are already indexed. No existing endpoint was modified.

## Verified

- Route responds: `200` with a valid token, `401` without.
- Response shape matches the table above.
- Not verified on real data: the local database has one profile and no conversations. The ordering, the free-slot filter and the exclusions still need a test with seeded members (for example `npm run seed`).

## Not done yet (decided to do later)

- **Who can see or chat.** A free slot does not mean the viewer may message the member. Free members cannot message non-matches (`canMessageBeforeMatch: false`) and members default to `allowMessagesFrom: "matches"`. A free viewer who taps a card can get a `403`. Needs a Gold gate, a locked-card shape, or a "match first" label.
- **Slot count can exceed the limit.** An incoming message un-archives the thread for the receiver, and existing matches skip the slot check. So "below the limit" means "has room", not a guarantee the chat will start.
- **Exact distance is exposed.** Round `distanceKm` to whole km before this goes to production.
- **Presence privacy.** Members with `showOnlineStatus: false` are still listed with `lastActiveAt` (the other feeds already do this). The chat list hides it. Align the feeds.
- **Scale.** The whole eligible list is built in memory before paging, as `near-you` does. This is fine for thousands of members. Beyond that, store an `activeChatCount` on the user and use a geo query.
- **Duplicate slot rule.** The 5 / 10 rule is written in three places (`chat.controllers.js` twice, `chat.routes.js`) and now a fourth. Move it into one helper.
- **Naming clash.** `/feed/live` is already documented as "Currently available members" (online in the last 30 minutes). Rename one of them in the app copy.

## Mobile steps

1. Add `currently-available` to `feedPath` in `explore_repository_impl.dart`.
2. Move the section from the dummy source to the live sections. Reuse the existing cache-then-network paging.
3. Send `latitude` and `longitude` from the device when the app has location permission.
4. If `viewerCoordinates` is `null`, show a "turn on location to see who is near you" hint.

## Acceptance

- Only members with a free slot are returned, nearest first, then farther.
- A member who fills their last slot disappears from the list. One who archives a chat appears.
- Blocked, passed and already-chatting members never appear.
- Paging works (`hasNext`, `totalCount`) and the shape matches `near-you`.
