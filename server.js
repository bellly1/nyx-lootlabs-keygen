/**
 * LootLabs → postback proof → claim page → EasyAuth 1-day key
 *
 * Anti-bypass flow:
 *   1. User opens YOUR loot-link (share this only)
 *   2. Completes LootLabs tasks
 *   3. LootLabs GET /api/lootlabs/postback?click_id=&ip=&unique_id=
 *      → we store a one-time "ticket" (unique_id + ip + puid)
 *   4. User lands on destination page → auto POST /api/claim
 *   5. Server only generates a key if a matching unused postback exists
 *   6. Ticket burned → one completion = one key
 *
 * Bypass tools that skip offers never fire postback → no key.
 * If a bypass somehow still triggers LootLabs completion, LootLabs still
 * gets the conversion (postback) and that ticket is claimed once.
 *
 * Destination URL does NOT need a bought domain — use Cloudflare Tunnel
 * (free HTTPS URL) while this server runs on your PC.
 */

require("dotenv").config();
const express = require("express");
const rateLimit = require("express-rate-limit");
const path = require("path");
const crypto = require("crypto");

const app = express();
const PORT = Number(process.env.PORT || 3000);

const EASYAUTH_BOT_TOKEN = (process.env.EASYAUTH_BOT_TOKEN || "").trim();
// Correct EasyAuth app id (Roblox / Nyx). Do not use lookalike typos like app_mjLPUl0F.
const EASYAUTH_APP_ID_RAW = (process.env.EASYAUTH_APP_ID || "app_mjlPU10F").trim();
const EASYAUTH_APP_ID =
  EASYAUTH_APP_ID_RAW === "app_mjLPUl0F" || !EASYAUTH_APP_ID_RAW
    ? "app_mjlPU10F"
    : EASYAUTH_APP_ID_RAW;
const EASYAUTH_API_BASE = (process.env.EASYAUTH_API_BASE || "https://api.easyauth.site").replace(/\/$/, "");
const KEY_DURATION_SECONDS = Number(process.env.KEY_DURATION_SECONDS || 86400);
const KEY_LEVEL = Number(process.env.KEY_LEVEL || 0);
const KEY_MAX_ACTIVATIONS = Number(process.env.KEY_MAX_ACTIVATIONS || 1);
const KEY_HWID_LOCK = String(process.env.KEY_HWID_LOCK || "true").toLowerCase() !== "false";
const KEY_NOTE = process.env.KEY_NOTE || "lootlabs";
const CLAIM_SECRET = (process.env.CLAIM_SECRET || "").trim();
const POSTBACK_SECRET = (process.env.POSTBACK_SECRET || "").trim();
// If true (default), refuse claim without a matching LootLabs postback
const REQUIRE_POSTBACK = String(process.env.REQUIRE_POSTBACK || "true").toLowerCase() !== "false";
const TICKET_TTL_MS = Number(process.env.TICKET_TTL_MS || 30 * 60 * 1000); // 30 min

/**
 * Postback tickets (in-memory). Production scale → Redis.
 * key: unique_id
 * value: { clickId, ip, uniqueId, createdAt, usedAt, keyIssued }
 */
const ticketsByUnique = new Map();
/** ip -> list of unique_ids still unused (for IP match without puid) */
const openByIp = new Map();
/** click_id (puid) -> list of unique_ids */
const openByClick = new Map();

function pruneTickets() {
  const now = Date.now();
  for (const [uid, t] of ticketsByUnique) {
    if (t.usedAt) continue;
    if (now - t.createdAt > TICKET_TTL_MS) {
      ticketsByUnique.delete(uid);
      removeFromIndex(openByIp, t.ip, uid);
      removeFromIndex(openByClick, t.clickId, uid);
    }
  }
}

function removeFromIndex(map, key, uid) {
  if (!key) return;
  const list = map.get(key);
  if (!list) return;
  const next = list.filter((x) => x !== uid);
  if (next.length) map.set(key, next);
  else map.delete(key);
}

function addToIndex(map, key, uid) {
  if (!key) return;
  const list = map.get(key) || [];
  list.push(uid);
  map.set(key, list);
}

function clientIp(req) {
  const xf = req.headers["x-forwarded-for"];
  if (typeof xf === "string" && xf.length) {
    return xf.split(",")[0].trim();
  }
  return (req.ip || req.socket?.remoteAddress || "").replace(/^::ffff:/, "");
}

function normalizeIp(ip) {
  return String(ip || "")
    .trim()
    .replace(/^::ffff:/, "")
    .toLowerCase();
}

app.set("trust proxy", 1);
app.use(express.json({ limit: "32kb" }));
app.use(express.urlencoded({ extended: false }));
app.use(express.static(path.join(__dirname, "public")));

// Claim = creates an EasyAuth key. Keep low so bots can't farm.
// Status polling uses a separate higher limit (page waits for postback).
const claimLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: { ok: false, error: "Too many claims. Wait a few minutes, then finish the locker again." },
});

const statusLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { ok: false, error: "Too many status checks. Refresh in a minute." },
});

const postbackLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
});

function requireConfig(res) {
  if (!EASYAUTH_BOT_TOKEN || !EASYAUTH_BOT_TOKEN.startsWith("ea_")) {
    res.status(500).json({
      ok: false,
      error: "Server missing EASYAUTH_BOT_TOKEN (create bot token in EasyAuth dashboard).",
    });
    return false;
  }
  return true;
}

async function generateOneDayKey(noteOverride) {
  const url = `${EASYAUTH_API_BASE}/api/v1/discord/${encodeURIComponent(EASYAUTH_APP_ID)}/generatekey`;
  const body = {
    level: KEY_LEVEL,
    duration_seconds: KEY_DURATION_SECONDS,
    max_activations: KEY_MAX_ACTIVATIONS,
    hwid_lock: KEY_HWID_LOCK,
    note: noteOverride || KEY_NOTE,
    count: 1,
  };

  const resp = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${EASYAUTH_BOT_TOKEN}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(body),
  });

  const text = await resp.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`EasyAuth bad response (${resp.status}): ${text.slice(0, 200)}`);
  }

  if (!resp.ok) {
    const rawErr = data.error || data.message || data;
    const msg =
      typeof rawErr === "string"
        ? rawErr
        : JSON.stringify(rawErr);
    throw new Error(`EasyAuth ${resp.status}: ${msg}`);
  }

  // EasyAuth success shape: { ok: true, data: { key: "...", keys: ["..."] } }
  const key =
    data.data?.key ||
    (Array.isArray(data.data?.keys) && data.data.keys[0]) ||
    data.key ||
    data.license ||
    data.license_key ||
    (Array.isArray(data.keys) && data.keys[0]) ||
    (Array.isArray(data.data) && (data.data[0]?.key || data.data[0])) ||
    data.result?.key ||
    null;

  if (!key || typeof key !== "string") {
    throw new Error(`EasyAuth response missing key field: ${text.slice(0, 300)}`);
  }

  return { key, raw: data };
}

function formatDuration(sec) {
  if (sec >= 86400 && sec % 86400 === 0) return `${sec / 86400} day(s)`;
  if (sec >= 3600) return `${Math.round(sec / 3600)} hour(s)`;
  return `${sec} second(s)`;
}

// Health
app.get("/api/health", (_req, res) => {
  pruneTickets();
  res.json({
    ok: true,
    app: EASYAUTH_APP_ID,
    duration_seconds: KEY_DURATION_SECONDS,
    has_bot_token: Boolean(EASYAUTH_BOT_TOKEN && EASYAUTH_BOT_TOKEN.startsWith("ea_")),
    require_postback: REQUIRE_POSTBACK,
    open_tickets: ticketsByUnique.size,
  });
});

/**
 * LootLabs Postback (Advanced tab)
 * GET with: click_id (from &puid=), ip, unique_id
 *
 * Panel URL example:
 *   https://YOUR-TUNNEL/api/lootlabs/postback
 * LootLabs appends ?click_id=...&ip=...&unique_id=...
 *
 * Optional: ?secret=POSTBACK_SECRET if you set POSTBACK_SECRET in .env
 * and append it in the panel URL path/query.
 */
function handlePostback(req, res) {
  try {
    pruneTickets();

    if (POSTBACK_SECRET) {
      const s = String(req.query.secret || req.query.s || "").trim();
      if (s !== POSTBACK_SECRET) {
        console.warn("[postback] rejected: bad secret");
        return res.status(403).send("forbidden");
      }
    }

    // LootLabs docs: click_id, ip, unique_id
    // Also accept common aliases some panels use
    const clickId = String(
      req.query.click_id || req.query.clickid || req.query.puid || ""
    ).trim();
    const ip = normalizeIp(req.query.ip || req.query.user_ip || "");
    const uniqueId = String(
      req.query.unique_id || req.query.uniqueid || req.query.txid || ""
    ).trim();

    if (!uniqueId) {
      // Still ack so LootLabs does not retry forever on misconfig noise
      console.warn("[postback] missing unique_id", req.query);
      return res.status(200).send("ok");
    }

    if (ticketsByUnique.has(uniqueId)) {
      // Already recorded — idempotent
      return res.status(200).send("ok");
    }

    const ticket = {
      clickId: clickId || null,
      ip: ip || null,
      uniqueId,
      createdAt: Date.now(),
      usedAt: null,
      keyIssued: null,
    };
    ticketsByUnique.set(uniqueId, ticket);
    if (ip) addToIndex(openByIp, ip, uniqueId);
    if (clickId) addToIndex(openByClick, clickId, uniqueId);

    console.log(
      `[postback] ticket ${uniqueId.slice(0, 12)}… ip=${ip || "?"} puid=${clickId || "—"}`
    );
    return res.status(200).send("ok");
  } catch (err) {
    console.error("[postback]", err);
    return res.status(200).send("ok"); // never break LootLabs side
  }
}

app.get("/api/lootlabs/postback", postbackLimiter, handlePostback);
app.get("/api/lootlabspostback", postbackLimiter, handlePostback); // alias from docs example
app.get("/api/lootlabs", postbackLimiter, handlePostback);

/**
 * Find and consume one unused ticket for this claimer.
 * Match priority: unique_id → click_id/puid → client IP
 */
function consumeTicket({ uniqueId, clickId, ip }) {
  pruneTickets();

  let uid = null;

  if (uniqueId && ticketsByUnique.has(uniqueId)) {
    const t = ticketsByUnique.get(uniqueId);
    if (!t.usedAt) uid = uniqueId;
  }

  if (!uid && clickId) {
    const list = openByClick.get(clickId) || [];
    for (const candidate of list) {
      const t = ticketsByUnique.get(candidate);
      if (t && !t.usedAt) {
        uid = candidate;
        break;
      }
    }
  }

  if (!uid && ip) {
    const list = openByIp.get(ip) || [];
    for (const candidate of list) {
      const t = ticketsByUnique.get(candidate);
      if (t && !t.usedAt) {
        uid = candidate;
        break;
      }
    }
  }

  if (!uid) return null;

  const t = ticketsByUnique.get(uid);
  t.usedAt = Date.now();
  removeFromIndex(openByIp, t.ip, uid);
  removeFromIndex(openByClick, t.clickId, uid);
  return t;
}

/**
 * Claim once when postback ticket is ready.
 * Each LootLabs completion (unique_id) → one NEW EasyAuth key.
 * Re-claiming the same completion will not mint another key.
 */
app.post("/api/claim", claimLimiter, async (req, res) => {
  try {
    if (!requireConfig(res)) return;

    const secret = String(req.body?.s || req.query?.s || "").trim();
    if (CLAIM_SECRET && secret !== CLAIM_SECRET) {
      return res.status(403).json({ ok: false, error: "Invalid claim secret." });
    }

    const clickId = String(
      req.body?.puid || req.body?.click_id || req.query?.puid || ""
    ).trim();
    const uniqueId = String(req.body?.unique_id || req.query?.unique_id || "").trim();
    const ip = normalizeIp(clientIp(req));

    let ticket = null;
    if (REQUIRE_POSTBACK) {
      // If they already claimed this session's ticket, return the same key (no double generate)
      if (uniqueId) {
        const existing = ticketsByUnique.get(uniqueId);
        if (existing && existing.usedAt && existing.fullKey) {
          return res.json({
            ok: true,
            key: existing.fullKey,
            duration_seconds: KEY_DURATION_SECONDS,
            duration_label: formatDuration(KEY_DURATION_SECONDS),
            message: "Paste this key into Nyx.",
            reused: true,
            anti_bypass: true,
          });
        }
      }

      ticket = consumeTicket({ uniqueId, clickId, ip });
      if (!ticket) {
        return res.status(403).json({
          ok: false,
          error:
            "No LootLabs completion found for you yet. Finish the locker (do not use a bypass), then open this page again.",
          code: "NO_POSTBACK",
          hint: "Bypass tools skip offers → no postback → no key. Use the real loot-link only.",
        });
      }
    }

    // Brand-new EasyAuth key every successful LootLabs completion
    const note = ticket
      ? `${KEY_NOTE}:${String(ticket.uniqueId).slice(0, 16)}`
      : KEY_NOTE;

    const { key } = await generateOneDayKey(note);
    if (ticket) {
      ticket.keyIssued = key.slice(0, 6) + "…";
      ticket.fullKey = key; // allow one refresh to re-show same key
    }

    console.log(
      `[claim] NEW key ip=${ip} ticket=${ticket?.uniqueId?.slice(0, 12) || "none"}`
    );

    res.json({
      ok: true,
      key,
      duration_seconds: KEY_DURATION_SECONDS,
      duration_label: formatDuration(KEY_DURATION_SECONDS),
      message: "Paste this key into Nyx.",
      anti_bypass: REQUIRE_POSTBACK,
    });
  } catch (err) {
    console.error("[claim]", err.message || err);
    res.status(502).json({
      ok: false,
      error: err.message || "Failed to generate key",
    });
  }
});

/**
 * Poll helper: is a ticket ready? Does NOT create a key.
 * Frontend should poll this, then call /api/claim once.
 */
app.get("/api/claim/status", statusLimiter, (req, res) => {
  pruneTickets();
  const clickId = String(req.query.puid || req.query.click_id || "").trim();
  const ip = normalizeIp(clientIp(req));

  let ready = false;
  if (clickId) {
    const list = openByClick.get(clickId) || [];
    ready = list.some((uid) => {
      const t = ticketsByUnique.get(uid);
      return t && !t.usedAt;
    });
  }
  if (!ready && ip) {
    const list = openByIp.get(ip) || [];
    ready = list.some((uid) => {
      const t = ticketsByUnique.get(uid);
      return t && !t.usedAt;
    });
  }

  res.json({
    ok: true,
    ready,
    require_postback: REQUIRE_POSTBACK,
  });
});

/**
 * Admin test generate (skips postback). Protect with CLAIM_SECRET.
 * GET /api/test-generate?s=...
 */
app.get("/api/test-generate", claimLimiter, async (req, res) => {
  try {
    if (!requireConfig(res)) return;
    if (CLAIM_SECRET && String(req.query.s || "") !== CLAIM_SECRET) {
      return res.status(403).json({ ok: false, error: "Invalid secret" });
    }
    const { key, raw } = await generateOneDayKey();
    res.json({ ok: true, key, duration_seconds: KEY_DURATION_SECONDS, raw });
  } catch (err) {
    res.status(502).json({ ok: false, error: err.message || "fail" });
  }
});

/**
 * Dev helper: simulate a LootLabs postback (local only / with secret)
 * GET /api/dev/fake-postback?ip=1.2.3.4&puid=test
 */
app.get("/api/dev/fake-postback", (req, res) => {
  if (process.env.ALLOW_DEV_FAKE !== "true") {
    return res.status(404).json({ ok: false, error: "disabled" });
  }
  if (CLAIM_SECRET && String(req.query.s || "") !== CLAIM_SECRET) {
    return res.status(403).json({ ok: false, error: "Invalid secret" });
  }
  const uniqueId = crypto.randomBytes(16).toString("hex");
  const clickId = String(req.query.puid || req.query.click_id || "dev").trim();
  const ip = normalizeIp(req.query.ip || clientIp(req));
  req.query = { click_id: clickId, ip, unique_id: uniqueId, secret: POSTBACK_SECRET || undefined };
  return handlePostback(req, res);
});

app.listen(PORT, () => {
  const pub = (process.env.PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/$/, "");
  console.log("");
  console.log("  Nyx LootLabs keygen (postback anti-bypass)");
  console.log(`  Local:  http://localhost:${PORT}`);
  console.log(`  App:    ${EASYAUTH_APP_ID}`);
  console.log(`  Key:    ${KEY_DURATION_SECONDS}s (${formatDuration(KEY_DURATION_SECONDS)})`);
  console.log(`  Token:  ${EASYAUTH_BOT_TOKEN ? "set" : "MISSING — set EASYAUTH_BOT_TOKEN in .env"}`);
  console.log(`  Postback required: ${REQUIRE_POSTBACK}`);
  console.log("");
  console.log("  ── What to paste into LootLabs ──");
  console.log("  Destination URL (locker unlock page):");
  if (CLAIM_SECRET) {
    console.log(`    ${pub}/?s=${CLAIM_SECRET}`);
  } else {
    console.log(`    ${pub}/`);
  }
  console.log("");
  console.log("  Postback URL (Advanced tab):");
  if (POSTBACK_SECRET) {
    console.log(`    ${pub}/api/lootlabs/postback?secret=${POSTBACK_SECRET}`);
  } else {
    console.log(`    ${pub}/api/lootlabs/postback`);
  }
  console.log("");
  console.log("  Share ONLY your loot-link with users (not the destination).");
  console.log("  Free public URL without a domain: run cloudflared (see README).");
  console.log("");
});
