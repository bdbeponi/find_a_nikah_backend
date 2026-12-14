import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import rateLimit from "express-rate-limit";
import path, { dirname } from "path";
import { fileURLToPath } from "url";

// Registers every schema with mongoose up front
import "./models/index.js";

import mongoose from "mongoose";

import authRouter from "./routes/auth.routes.js";
import userRouter from "./routes/user.routes.js";
import adminRouter from "./routes/admin.routes.js";
import profileRouter from "./routes/profile.routes.js";
import discoveryRouter from "./routes/discovery.routes.js";
import onboardingRouter from "./routes/onboarding.routes.js";
import {
  likeRouter,
  passRouter,
  matchRouter,
  blockRouter,
  reportRouter,
  favoriteRouter,
} from "./routes/interaction.routes.js";
import { conversationRouter, messageRouter, meRouter } from "./routes/chat.routes.js";
import feedRouter from "./routes/feed.routes.js";
import pageRouter from "./routes/page.routes.js";
import notificationRouter from "./routes/notification.routes.js";
import deviceRouter from "./routes/device.routes.js";
import supportRouter from "./routes/support.routes.js";
import {
  planRouter,
  paymentRouter,
  subscriptionRouter,
} from "./routes/billing.routes.js";
import { errorHandler } from "./middlewares/error.middlewares.js";
import { securityHeaders } from "./middlewares/security.middlewares.js";
import {
  ensureBody,
  sanitizeRequest,
} from "./middlewares/sanitize.middlewares.js";
import { clearCacheOnWrite } from "./utils/cache.js";
import { ApiError } from "./utils/apiError.js";

// __dirname setup for ES Module
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const app = express();

// Trust reverse proxy hops (e.g. ngrok, load balancers, Cloudflare)
// Required for express-rate-limit to read X-Forwarded-For safely
app.set("trust proxy", 1);

// Nothing gains from telling the world which framework this is
app.disable("x-powered-by");
app.use(securityHeaders);

// CORS - explicit origin list, credentials on so HTTP-only cookies work.
// Read per request, never at module scope: this file is imported before
// index.js runs, so anything captured up here would see an empty process.env
// and quietly fall back to the default.
const allowedOrigins = () =>
  (process.env.CORS_ORIGIN || "http://localhost:3002")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins().includes(origin)) {
        return callback(null, true);
      }
      callback(new ApiError(403, `Origin ${origin} is not allowed by CORS`));
    },
    credentials: true,
  })
);

app.use(cookieParser());
// The raw bytes are kept alongside the parsed body purely for the payment
// webhook: its HMAC is over exactly what the gateway sent, and re-stringifying
// the parsed object reorders keys, so every real callback would fail the check.
app.use(
  express.json({
    limit: "1mb",
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    },
  })
);
app.use(express.urlencoded({ extended: true, limit: "1mb" }));

// Both after the body parsers and before any route. ensureBody gives every
// controller an object to destructure; sanitizeRequest refuses anything
// carrying a Mongo operator as a field name. See sanitize.middlewares.js.
app.use(ensureBody);
app.use(sanitizeRequest);

app.use(
  "/api",
  rateLimit({
    windowMs: 60 * 1000,
    limit: 300,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, message: "Too many requests, slow down" },
  })
);

// Uploaded images are served from disk, never stored in MongoDB
app.use(
  "/public/upload",
  express.static(path.join(__dirname, "../public/upload"), {
    maxAge: "7d",
    // Never let a browser second-guess the type of an uploaded file
    setHeaders: (res) => res.setHeader("X-Content-Type-Options", "nosniff"),
  })
);

app.get("/", (req, res) => {
  res.send("🚀 Find A Nikah backend is running successfully!");
});

/**
 * Health, for the load balancer.
 *
 * Reports the database too: a process that is listening but cannot reach Mongo
 * answers every real request with a 500, and a health check that only proves
 * "node is running" would keep routing traffic to it. readyState 1 is
 * connected; anything else is degraded, and the 503 takes it out of rotation.
 */
app.get("/health", (req, res) => {
  const connected = mongoose.connection.readyState === 1;
  res.status(connected ? 200 : 503).json({
    success: connected,
    status: connected ? "healthy" : "degraded",
    database: connected ? "connected" : "disconnected",
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
  });
});

// Routes
// Every successful write empties the response cache, so no controller has to
// remember to.
app.use("/api/v1", clearCacheOnWrite);

app.use("/api/v1/auth", authRouter);
app.use("/api/v1/onboarding", onboardingRouter); // shakil
app.use("/api/v1/users", userRouter);
app.use("/api/v1/admin", adminRouter);

app.use("/api/v1/profile", profileRouter);
app.use("/api/v1/profiles", discoveryRouter);
app.use("/api/v1/discovery", discoveryRouter);
app.use("/api/v1/notifications", notificationRouter);
// One mount per prefix. A router mounted at "/api/v1" would run its own
// router.use(verifyJWT) against every /api/v1 request, including the ones meant
// for a router mounted after it - which is how the public pricing endpoint
// started answering 401.
app.use("/api/v1/likes", likeRouter);
app.use("/api/v1/passes", passRouter); // shakil
app.use("/api/v1/favorites", favoriteRouter);
app.use("/api/v1/favourites", favoriteRouter);
app.use("/api/v1/matches", matchRouter);
app.use("/api/v1/blocks", blockRouter);
app.use("/api/v1/reports", reportRouter);
app.use("/api/v1/conversations", conversationRouter);
app.use("/api/v1/messages", messageRouter);
app.use("/api/v1/plans", planRouter);
app.use("/api/v1/payments", paymentRouter);
app.use("/api/v1/subscriptions", subscriptionRouter);
app.use("/api/v1/support", supportRouter);
app.use("/api/v1/devices", deviceRouter);
app.use("/api/v1/me", meRouter);
app.use("/api/v1/feed", feedRouter);
app.use("/api/v1/pages", pageRouter);

// Android App Links & iOS Universal Links (BE-9)
app.get("/.well-known/assetlinks.json", (req, res) => {
  res.setHeader("Content-Type", "application/json");
  return res.json([
    {
      relation: ["delegate_permission/common.handle_all_urls"],
      target: {
        namespace: "android_app",
        package_name: "com.findanikah.app",
        sha256_cert_fingerprints: [
          "14:6D:E9:7F:02:4F:95:97:54:3D:28:44:88:EC:32:04:88:80:67:86:F8:8C:1D:30:4A:26:A1:AC:3B:18:8E:28"
        ],
      },
    },
  ]);
});

app.get(["/.well-known/apple-app-site-association", "/apple-app-site-association"], (req, res) => {
  res.setHeader("Content-Type", "application/json");
  return res.json({
    applinks: {
      apps: [],
      details: [
        {
          appID: "TEAMID.com.findanikah.app",
          paths: ["/feed/post/*", "/feed/u/*", "/profiles/*"],
        },
      ],
    },
  });
});

// Web Fallback for Shared Links (BE-9 & B-07)
app.get(["/feed/post/:id", "/feed/u/:id", "/profiles/:id", "/profile/:id"], async (req, res) => {
  const isPost = req.path.includes("/post/");
  const isProfile = req.path.includes("/profile");
  const id = req.params.id;
  let title = "Find A Nikah - Muslim Marriage & Community";
  let description = "Connect with righteous Muslims for marriage and join halal community discussions.";

  try {
    if (isPost && mongoose.isValidObjectId(id)) {
      const { FeedPost } = await import("./models/feedPost.model.js");
      const post = await FeedPost.findById(id).lean();
      if (post && !post.isDeleted) {
        title = "Post on Find A Nikah";
        description = post.body.slice(0, 160);
      }
    } else if (isProfile && mongoose.isValidObjectId(id)) {
      const { Profile } = await import("./models/profile.model.js");
      const { User } = await import("./models/user.model.js");
      const [p, u] = await Promise.all([
        Profile.findOne({ $or: [{ _id: id }, { userId: id }] }).lean(),
        User.findById(id).lean(),
      ]);
      if (p || u) {
        const name = u?.fullName || "Member";
        title = `${name}'s Profile on Find A Nikah`;
        description = p?.aboutMe ? p.aboutMe.slice(0, 160) : `View ${name}'s marriage profile on Find A Nikah.`;
      }
    }
  } catch (_) {}

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>${title}</title>
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta property="og:title" content="${title}">
  <meta property="og:description" content="${description}">
  <meta property="og:type" content="article">
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; background: #fafafa; }
    .card { background: #fff; padding: 32px; border-radius: 16px; box-shadow: 0 4px 20px rgba(0,0,0,0.08); max-width: 440px; text-align: center; }
    .btn { display: inline-block; background: #E91E63; color: #fff; padding: 12px 24px; border-radius: 24px; text-decoration: none; font-weight: 600; margin-top: 16px; }
  </style>
</head>
<body>
  <div class="card">
    <h2>${title}</h2>
    <p>${description}</p>
    <a class="btn" href="findanikah://${req.path.slice(1)}">Open in App</a>
  </div>
</body>
</html>`;
  return res.status(200).send(html);
});






// 404 for unmatched API routes
app.use("/api", (req, res) => {
  res
    .status(404)
    .json({ success: false, message: `Route ${req.originalUrl} not found` });
});

// Must stay last - Express only treats a 4-arg middleware as an error handler
app.use(errorHandler);

export { app };
