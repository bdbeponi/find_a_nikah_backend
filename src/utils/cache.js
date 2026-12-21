import Redis from "ioredis";

/**
 * Response cache for the public, read-only endpoints.
 *
 * No REDIS_URL means every function here is a no-op and the app reads MongoDB
 * on every request. Set REDIS_URL and the public reads start coming out of
 * memory instead.
 *
 * Three rules keep it from ever serving the wrong thing:
 *
 *   - GET only, and only 200s go in.
 *   - Never for a request that carries a login. A signed-in member can ask for
 *     things a guest cannot (a moderator can list hidden profiles through the
 *     same endpoint), so a cached copy of their answer must never reach
 *     anybody else.
 *   - Any successful create/update/delete clears the whole cache. The volume
 *     here is tiny and admin writes are rare, so per-key invalidation would be
 *     bookkeeping nobody would keep correct.
 *
 * Redis being down is not an error the user should see: every call is wrapped,
 * a failure just means the request goes to the database as usual.
 */
const PREFIX = "findanikah:cache:";
const MEM_MAX_KEYS = 500;

export const usingCache = Boolean(process.env.REDIS_URL);

let client = null;
let redisReady = false;
let complained = false;

// In-memory fallback when REDIS_URL is unset or Redis is unreachable so public
// endpoints stay fast even against a remote MongoDB host.
const memCache = new Map();

const memGet = (key) => {
  const entry = memCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    memCache.delete(key);
    return null;
  }
  return entry.value;
};

const memSet = (key, value, ttl) => {
  if (memCache.size >= MEM_MAX_KEYS && !memCache.has(key)) {
    const oldest = memCache.keys().next().value;
    if (oldest !== undefined) memCache.delete(oldest);
  }
  memCache.set(key, { value, expiresAt: Date.now() + ttl * 1000 });
};

const connect = () => {
  if (!usingCache || client) return client;

  client = new Redis(process.env.REDIS_URL, {
    // A slow cache must not become a slow site: fail fast and fall through to
    // the database rather than queue requests waiting for a reconnect.
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    connectTimeout: 2000,
    retryStrategy: (times) => Math.min(times * 500, 10_000),
  });

  client.on("error", (err) => {
    redisReady = false;
    if (!complained) {
      complained = true;
      console.warn(`⚠️  Redis unavailable (${err.message}) - using in-memory cache`);
    }
  });
  client.on("ready", () => {
    redisReady = true;
    complained = false;
    console.log("✅ Redis connected - public reads are cached");
  });

  return client;
};

/** Used by the check script to run the logic against a stand-in. */
export const setClient = (stub) => {
  client = stub;
  redisReady = Boolean(stub);
};

const safe = async (run, fallback = null) => {
  if (!usingCache && !client) return fallback;
  const conn = connect();
  if (!redisReady && !conn) return fallback;
  try {
    return await run(conn);
  } catch {
    return fallback;
  }
};

const isAuthed = (req) =>
  Boolean(
    req.cookies?.accessToken ||
      req.cookies?.refreshToken ||
      req.headers?.authorization
  );

export const cacheKey = (req) => `${PREFIX}${req.originalUrl}`;

export const shouldCache = (req) => req.method === "GET" && !isAuthed(req);

/**
 * Serves a stored copy when there is one, otherwise records what the handler
 * produces. `ttl` is in seconds and is the longest anything can be stale for
 * if nothing is written in the meantime.
 */
export const cache =
  (ttl = 60) =>
  async (req, res, next) => {
    if (!shouldCache(req)) return next();

    const key = cacheKey(req);
    const useRedis = Boolean(client && redisReady) || usingCache;
    const hit = useRedis
      ? (await safe((c) => c.get(key))) ?? memGet(key)
      : memGet(key);

    if (hit) {
      res.set("X-Cache", "HIT");
      return res.type("application/json").send(hit);
    }

    res.set("X-Cache", "MISS");

    const send = res.json.bind(res);
    res.json = (body) => {
      if (res.statusCode === 200) {
        const serialized = JSON.stringify(body);
        memSet(key, serialized, ttl);
        if (useRedis) {
          // Not awaited: the user should not wait on the cache write.
          safe((c) => c.set(key, serialized, "EX", ttl));
        }
      }
      return send(body);
    };

    return next();
  };

/** Drops every cached response. Called after a write; rare by design. */
export const clearCache = async () => {
  memCache.clear();
  return safe(async (c) => {
    let cursor = "0";
    do {
      const [next, keys] = await c.scan(cursor, "MATCH", `${PREFIX}*`, "COUNT", 200);
      cursor = next;
      if (keys.length) await c.unlink(...keys);
    } while (cursor !== "0");
    return true;
  }, true);
};

/**
 * Anything that changes public data empties the cache, once the write has
 * actually succeeded. Sitting in app.js rather than in each controller means
 * there is no new endpoint that can quietly forget to do it.
 */
export const clearCacheOnWrite = (req, res, next) => {
  if (req.method === "GET") return next();

  res.on("finish", () => {
    if (res.statusCode >= 200 && res.statusCode < 300) clearCache();
  });

  return next();
};
