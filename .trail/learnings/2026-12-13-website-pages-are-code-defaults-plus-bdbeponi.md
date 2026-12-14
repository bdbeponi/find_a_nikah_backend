---
title: "Website pages are code defaults plus admin overrides, rendered as text not HTML"
author: Bdbeponi
date: 2026-12-13
branch: shuvodristy
cost: { minutes: 49, tokens: 388723 }
id: l-b4df8aee
scope: repo
status: active
src: agent
touches:
  - src/models/page.model.js
  - src/models/contactMessage.model.js
  - src/models/index.js
  - src/controllers/page.controllers.js
  - src/routes/page.routes.js
  - src/routes/admin.routes.js
  - src/app.js
  - src/scripts/check-auth.js
  - src/middlewares/auth.middlewares.js
  - src/controllers/auth.controllers.js
---

## Decided
- Admin-editable website pages are a `Page` model with built-in defaults in code (`DEFAULT_PAGES` in `shuvodristy_backend/src/controllers/page.controllers.js`). A DB row only exists after an admin edit and overrides the default field by field (`mergePage`); deleting it resets a built-in page. An empty DB still serves a full site.
- Page `body` is plain text ("## " headings, "- " list items, blank-line paragraphs), rendered as text by `shuvodristy_frontend/src/components/RichText.js`, never as HTML, so a page edit cannot inject script.
- Named layout fields (hero title, pillars, steps, contact phone/email) live in `data` (Map of strings), so the admin edits them without code changes.
- Page edits need admin/super_admin (the existing `canBill` guard), not moderator: a page is public the moment it is saved.
- Slugs that collide with fixed frontend routes (login, admin, search, new, ...) are rejected by `RESERVED` in the controller.
- The backend deliberately keeps chat messages out of the bell notifications (rule "B3"): notify() sends message_received only as an FCM push and never stores it; every bell query excludes message types. The mobile app relies on this, so the backend was left as is.
- The web shows message alerts itself: it polls the total unread count every 15s, puts a badge on the Chat tab, shows a toast, and shows a browser Notification when the tab is hidden. All of this is off while on /chat.

## Watch out
- Frontend (Next 16) has Cache Components turned off on purpose; `src/lib/server.js` calls `connection()` so CMS pages are fresh on every request.
- Backend dev CORS_ORIGIN is http://localhost:3002, so the frontend runs on port 3002.
- The conversation `unread` field is a map keyed by user id, not a number.
- Up to 15s of lag. For instant alerts, use the socket.io events the backend already emits.

In the code:
- shuvodristy_backend/src/services/notification.service.js notify() (message bypass), controllers/notification.controllers.js ($nin message types)
- GET /api/v1/messages/unread-count -> {count} (chat.controllers.js getUnreadCount)
- shuvodristy_frontend/src/components/AppShell.js useMessageAlerts, .tab-badge/.msg-toast in globals.css

## Tried and ruled out
- Adding message_received rows to the bell list in notify(): it would break the mobile contract and duplicate the push.
