import { asyncHandler } from "../utils/asyncHandler.js";
import { ApiError } from "../utils/apiError.js";
import { ApiResponse } from "../utils/apiResponse.js";
import { requireString } from "../utils/requireString.js";
import { buildPaginationMeta, getPagination } from "../utils/pagination.js";
import { Page } from "../models/page.model.js";
import { ContactMessage } from "../models/contactMessage.model.js";
import { recordAudit } from "../services/audit.service.js";
import fs from "fs";
import path from "path";

/**
 * Built-in pages. The site works on day one from these; an admin edit saves a
 * Page row that overrides them field by field. Deleting that row restores the
 * default, so a built-in page can be reset but never lost.
 */
export const DEFAULT_PAGES = {
  home: {
    title: "Shuvodristy",
    metaDescription:
      "A matrimony destination connecting people and families through meaningful introductions, shared values and Bengali wedding traditions.",
    body: "",
    showInFooter: false,
    data: {
      heroImage: "/hero/couple.png",
      heroBadge: "",
      heroTitle: "Where hearts meet,",
      heroTitleAccent: "traditions unite.",
      heroSubtitle:
        "A thoughtful matrimony destination connecting people and families through meaningful introductions, shared values and the traditions of Bengali weddings.",
      heroCta: "Create your profile",
      stepsBadge: "Simple process",
      stepsTitle: "Your journey to",
      stepsTitleAccent: "forever",
      stepsText: "Finding your life partner takes four simple steps",
      step1Title: "Create your profile",
      step2Title: "Get reviewed",
      step3Title: "Search and connect",
      step4Title: "Match and talk",
      step1: "Register with your phone number and create your profile.",
      step2: "Our team reviews every new profile before it is shown to anyone.",
      step3: "Search for a bride or groom by age, religion, marital status and location.",
      step4: "Send interest. When it is mutual, you are matched and can talk.",
      // Trust strip under the hero: keep every claim true
      stat1Value: "100%",
      stat1Label: "Profiles reviewed before they go live",
      stat2Value: "Verified",
      stat2Label: "ID-checked members carry a blue tick",
      stat3Value: "Match first",
      stat3Label: "Chat opens only when interest is mutual",
      bannerTitle: "Built for Bengali families",
      bannerText: "Parents and relatives can create and manage a profile on behalf of a son, daughter, brother or sister.",
      // "Why choose us" section. The stat badge and the testimonial stay hidden until filled with real ones.
      whyBadge: "Why choose us",
      whyTitle: "Built on",
      whyTitleAccent: "trust,",
      whyTitleEnd: "made for families",
      whyText:
        "Shuvodristy brings the care of a family introduction to a modern platform: reviewed profiles, private conversations and safety tools at every step.",
      why1Title: "Reviewed profiles",
      why1Text: "Every new profile is checked by our team before other members can see it",
      why2Title: "Verified members",
      why2Text: "Members who pass ID verification carry a blue tick on their profile",
      why3Title: "Family-focused",
      why3Text: "Parents and relatives can create and manage a profile for a loved one",
      why4Title: "Private and safe",
      why4Text: "Chat opens only after a mutual match, and you can block or report anyone",
      whyCta: "Start your journey",
      whyImage: "/hero/couple.png",
      whyStatValue: "",
      whyStatLabel: "",
      quoteText: "",
      quoteName: "",
      quoteDate: "",
    },
  },
  about: {
    title: "About Shuvodristy",
    metaDescription: "Who we are and how Shuvodristy helps families find the right match.",
    body: `Shuvodristy is a matrimony service for Bengali individuals and families looking for a life partner.

## What we believe
Marriage joins two people and two families. We keep introductions respectful, private and honest, so both sides can decide with confidence.

## How we keep it safe
Every new profile starts hidden. Our moderators review each profile before anyone else can see it, and members can report any profile or photo that breaks the rules. Contact details are only shared between members who have matched.

## For families
Parents and relatives can create and manage a profile on behalf of a son, daughter, brother or sister.`,
  },
  contact: {
    title: "Contact us",
    metaDescription: "Get in touch with the Shuvodristy team.",
    body: "Questions about your profile, membership or safety? Send us a message and our team will reply by email.",
    // The site footer reads these too: bio, contact lines, app and social links (empty = hidden)
    data: {
      email: "support.shuvodristy@gmail.com",
      phone: "",
      address: "",
      hours: "",
      footerBio:
        "A Bengali matrimony platform connecting people and families through meaningful introductions, shared values and wedding traditions.",
      playStoreUrl: "",
      facebookUrl: "",
      instagramUrl: "",
      youtubeUrl: "",
      linkedinUrl: "",
      twitterUrl: "",
      tiktokUrl: "",
      whatsappNumber: "",
    },
  },
  services: {
    title: "Our services",
    metaDescription: "What Shuvodristy offers members and families looking for a life partner.",
    body: `Everything you need to find a life partner, in one place.

## Reviewed profiles
Every new profile is checked by our team before other members can see it.

## Partner search
Search for a bride or groom by age, religion, marital status, city, country and distance.

## Matching and private chat
Send interest to members you like. When the interest is mutual you are matched, and you can chat, share photos and send voice messages.

## ID verification
Upload an ID document and, once our team approves it, your profile shows a blue verified tick.

## Profiles for family members
Parents and relatives can create and manage a profile on behalf of a son, daughter, brother or sister.

## Safety tools
Block or report any member, and get help from our support team whenever you need it.`,
  },
  blog: {
    title: "Blog",
    metaDescription: "Stories, tips and news from Shuvodristy.",
    body: "Stories, advice and news about finding a life partner.",
    showInFooter: false,
  },
  "privacy-policy": {
    title: "Privacy Policy",
    metaDescription: "How Shuvodristy collects, uses and protects your information.",
    body: `This policy explains what information Shuvodristy collects and how it is used. Have it reviewed by your legal adviser before publishing.

## Information we collect
Account details you give us: name, phone number, email address, gender and password (stored only as a secure hash).
Profile details you choose to add: date of birth, height, marital status, religion, education, profession, family details, partner preferences and photos.

## How profiles are shown
New profiles and photos are reviewed by our moderators before other members can see them. You can choose whether each photo is public, visible to matches only, or private, and you can hide your profile from search at any time.

## Contact details
Your phone number and email are never shown in search. They are only shared with a member you have matched with, and only when that member has an active membership.

## Your choices
You can edit or delete your profile, remove photos, block or report members, and delete your account from your settings.

## Contact
For privacy questions, use the contact page.`,
  },
  terms: {
    title: "Terms of Use",
    metaDescription: "The rules for using Shuvodristy.",
    body: `By creating an account you agree to these terms. Have them reviewed by your legal adviser before publishing.

## Eligibility
You must be at least 18 years old and legally able to marry.

## Honest profiles
Information and photos must be truthful and your own, or provided with the consent of the person the profile is for.

## Respectful conduct
Harassment, spam, and requests for money are not allowed. Members who break these rules may be suspended.

## Moderation
We review profiles and photos and may reject or hide content that breaks these terms.`,
  },
};

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
// Fixed routes of the website; a page with one of these addresses could never be reached
const RESERVED = new Set(["new", "admin", "login", "register", "dashboard", "search", "profile", "profiles", "matches", "api"]);
const MAX_DATA_KEYS = 50;

const toPlain = (doc) =>
  doc ? { ...doc, data: doc.data instanceof Map ? Object.fromEntries(doc.data) : doc.data || {} } : null;

/** Default and saved row, merged; saved values win. null when neither exists. */
export const mergePage = (slug, saved) => {
  const base = DEFAULT_PAGES[slug];
  if (!base && !saved) return null;
  return {
    slug,
    isBuiltIn: Boolean(base),
    isPublished: true,
    showInFooter: true,
    ...base,
    ...saved,
    data: { ...base?.data, ...saved?.data },
  };
};

const checkSlug = (slug) => {
  const value = String(slug || "").trim().toLowerCase();
  if (!SLUG.test(value) || value.length > 60) {
    throw new ApiError(400, "Slug may only contain lowercase letters, numbers and hyphens");
  }
  if (RESERVED.has(value)) throw new ApiError(400, `"${value}" is used by the website itself`);
  return value;
};

/* ------------------------------------------------------------------ public */

/** GET /api/v1/pages - published pages for the site navigation. */
const listPages = asyncHandler(async (_req, res) => {
  const saved = (await Page.find().select("slug title metaDescription isPublished showInFooter createdAt data").lean()).map(toPlain);
  const bySlug = new Map(saved.map((page) => [page.slug, page]));
  const slugs = new Set([...Object.keys(DEFAULT_PAGES), ...bySlug.keys()]);

  const pages = [...slugs]
    .map((slug) => mergePage(slug, bySlug.get(slug)))
    .filter((page) => page.isPublished)
    // metaDescription and createdAt feed the blog list (pages whose slug starts with "blog-")
    // ...and these fields feed the home page success stories ("story-") and testimonials ("testimonial-")
    .map(({ slug, title, showInFooter, metaDescription, createdAt, data }) => ({
      slug, title, showInFooter, metaDescription, createdAt,
      ...(/^(story|testimonial)-/.test(slug)
        ? { photo: data?.photo, married: data?.married, place: data?.place, rating: data?.rating }
        : {}),
    }));

  return res.status(200).json(new ApiResponse(200, pages, "Pages"));
});

/** GET /api/v1/pages/:slug */
const getPage = asyncHandler(async (req, res) => {
  const slug = String(req.params.slug).toLowerCase();
  const page = mergePage(slug, toPlain(await Page.findOne({ slug }).lean()));

  if (!page || !page.isPublished) throw new ApiError(404, "Page not found");

  return res.status(200).json(new ApiResponse(200, page, "Page"));
});

/** POST /api/v1/pages/contact - the public contact form. */
const sendContactMessage = asyncHandler(async (req, res) => {
  const { phone, subject } = req.body;
  const email = requireString(req.body.email, "Email").toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ApiError(400, "Enter a valid email");

  await ContactMessage.create({
    name: requireString(req.body.name, "Name"),
    email,
    phone: phone ? String(phone).trim() : undefined,
    subject: subject ? String(subject).trim() : undefined,
    message: requireString(req.body.message, "Message"),
  });

  return res.status(201).json(new ApiResponse(201, null, "Thank you, we will be in touch soon"));
});

/* ------------------------------------------------------------------- admin */

/** GET /api/v1/admin/pages - every page, built-in and custom, published or not. */
const listPagesAdmin = asyncHandler(async (_req, res) => {
  const saved = (await Page.find().lean()).map(toPlain);
  const bySlug = new Map(saved.map((page) => [page.slug, page]));
  const slugs = new Set([...Object.keys(DEFAULT_PAGES), ...bySlug.keys()]);

  const pages = [...slugs].map((slug) => {
    const page = mergePage(slug, bySlug.get(slug));
    return {
      slug,
      title: page.title,
      isBuiltIn: page.isBuiltIn,
      isPublished: page.isPublished,
      isEdited: bySlug.has(slug),
      updatedAt: page.updatedAt || null,
    };
  });

  return res.status(200).json(new ApiResponse(200, pages, "Pages"));
});

/** GET /api/v1/admin/pages/:slug - includes unpublished. */
const getPageAdmin = asyncHandler(async (req, res) => {
  const slug = checkSlug(req.params.slug);
  const page = mergePage(slug, toPlain(await Page.findOne({ slug }).lean()));
  if (!page) throw new ApiError(404, "Page not found");
  return res.status(200).json(new ApiResponse(200, page, "Page"));
});

/** PUT /api/v1/admin/pages/:slug - create or replace. */
const savePage = asyncHandler(async (req, res) => {
  const slug = checkSlug(req.params.slug);
  const { metaDescription, body, data, isPublished, showInFooter } = req.body;

  const update = { title: requireString(req.body.title, "Title"), updatedBy: req.user._id };
  if (metaDescription !== undefined) update.metaDescription = String(metaDescription);
  if (body !== undefined) update.body = String(body);
  if (typeof isPublished === "boolean") update.isPublished = isPublished;
  if (typeof showInFooter === "boolean") update.showInFooter = showInFooter;

  if (data !== undefined) {
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new ApiError(400, "data must be an object of text fields");
    }
    const entries = Object.entries(data);
    if (entries.length > MAX_DATA_KEYS) throw new ApiError(400, "Too many fields");
    update.data = Object.fromEntries(entries.map(([key, value]) => [key, String(value ?? "")]));
  }

  // The home page is the site's front door; hiding it would 404 the root URL
  if (slug === "home" && update.isPublished === false) {
    throw new ApiError(400, "The home page cannot be unpublished");
  }

  const page = await Page.findOneAndUpdate(
    { slug },
    { $set: update },
    { new: true, upsert: true, runValidators: true }
  ).lean();

  await recordAudit({
    actor: req.user,
    action: "page.saved",
    targetType: "Page",
    targetId: page._id,
    note: slug,
    ip: req.ip,
  });

  return res.status(200).json(new ApiResponse(200, mergePage(slug, toPlain(page)), "Page saved"));
});

/** DELETE /api/v1/admin/pages/:slug - removes a custom page, resets a built-in one. */
const deletePage = asyncHandler(async (req, res) => {
  const slug = checkSlug(req.params.slug);
  const removed = await Page.findOneAndDelete({ slug });
  if (!removed && !DEFAULT_PAGES[slug]) throw new ApiError(404, "Page not found");

  await recordAudit({
    actor: req.user,
    action: DEFAULT_PAGES[slug] ? "page.reset" : "page.deleted",
    targetType: "Page",
    targetId: removed?._id,
    note: slug,
    ip: req.ip,
  });

  return res
    .status(200)
    .json(new ApiResponse(200, null, DEFAULT_PAGES[slug] ? "Page reset to default" : "Page deleted"));
});

/** GET /api/v1/admin/contact-messages?handled=false */
const listContactMessages = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination(req.query);
  const filter = {};
  if (req.query.handled === "true") filter.isHandled = true;
  if (req.query.handled === "false") filter.isHandled = false;

  const [messages, totalCount] = await Promise.all([
    ContactMessage.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    ContactMessage.countDocuments(filter),
  ]);

  return res.status(200).json(
    new ApiResponse(
      200,
      { messages, pagination: buildPaginationMeta({ page, limit, totalCount }) },
      "Contact messages"
    )
  );
});

/** PATCH /api/v1/admin/contact-messages/:id { isHandled } */
const setContactMessageHandled = asyncHandler(async (req, res) => {
  if (typeof req.body.isHandled !== "boolean") {
    throw new ApiError(400, "isHandled must be true or false");
  }
  const message = await ContactMessage.findByIdAndUpdate(
    req.params.id,
    { isHandled: req.body.isHandled },
    { new: true }
  );
  if (!message) throw new ApiError(404, "Message not found");
  return res.status(200).json(new ApiResponse(200, message, "Updated"));
});

const PAGE_IMAGE_EXTS = new Set([".jpg", ".jpeg", ".png", ".webp"]);

/** POST /api/v1/admin/page-images (multipart "image") - a picture for a website page, e.g. a success story. */
const uploadPageImage = asyncHandler(async (req, res) => {
  const file = req.file;
  if (!file) throw new ApiError(400, "Choose a picture to upload");
  if (!PAGE_IMAGE_EXTS.has(path.extname(file.originalname || file.filename).toLowerCase()) || file.size > 8 * 1024 * 1024) {
    fs.unlink(file.path, () => {});
    throw new ApiError(400, "Use a JPG, PNG or WebP picture up to 8 MB");
  }
  return res.status(201).json(new ApiResponse(201, { url: `public/upload/${file.filename}` }, "Picture uploaded"));
});

export {
  uploadPageImage,
  listPages,
  getPage,
  sendContactMessage,
  listPagesAdmin,
  getPageAdmin,
  savePage,
  deletePage,
  listContactMessages,
  setContactMessageHandled,
};
