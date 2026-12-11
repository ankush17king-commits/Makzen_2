import crypto from "node:crypto";
import { getRedisTokenForKeyDerivation, redisDel, redisGetJson, redisSetJson } from "./redis.js";

export const DEFAULT_ADMIN_PIN_HASH =
  "mkz_v1_salt:3dc37327458c9a12daeae85579d6dc2951207936f1442817b67d6f63a11a0072";

export const ADMIN_PIN_KEY = "makzen:admin:pinhash";
const LOCKOUT_KEY_PREFIX = "makzen:admin:lockout:";
const COOKIE_NAME = "makzen_admin_session";
const SESSION_TTL_SECONDS = 2 * 60 * 60; // 2 hours
const MAX_ATTEMPTS = 5;
const BASE_LOCK_SECONDS = 30;
const MAX_LOCK_SECONDS = 300;

const WEAK_PASSCODES = new Set([
  "000000",
  "111111",
  "123456",
  "12345678",
  "654321",
  "121212",
  "1702",
  "170200",
  "password",
  "admin123",
  "makzen",
]);

function sha256Hex(input) {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

function timingSafeStrEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function createPinRecord(pin) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = sha256Hex(`${salt}:${pin}`);
  return `${salt}:${hash}`;
}

export function verifyPinRecord(pin, storedRecord) {
  if (!pin || !storedRecord || !storedRecord.includes(":")) return false;
  const idx = storedRecord.indexOf(":");
  const salt = storedRecord.slice(0, idx);
  const expectedHash = storedRecord.slice(idx + 1);
  if (!salt || !expectedHash) return false;
  const actualHash = sha256Hex(`${salt}:${pin}`);
  return timingSafeStrEqual(actualHash, expectedHash);
}

export function validateNewPasscode(pin) {
  const trimmed = String(pin || "").trim();
  if (trimmed.length < 6) {
    return "Passcode must be at least 6 characters long.";
  }
  if (trimmed.length > 32) {
    return "Passcode must be 32 characters or fewer.";
  }
  if (WEAK_PASSCODES.has(trimmed.toLowerCase()) || /^(.)\1+$/.test(trimmed)) {
    return "Please choose a stronger passcode (avoid repeated or common sequences).";
  }
  return null;
}

export async function getActiveAuthConfig() {
  const storedHash = await redisGetJson(ADMIN_PIN_KEY, null);
  if (storedHash && typeof storedHash === "string" && storedHash.includes(":")) {
    return {
      pinHash: storedHash,
      envPasscode: null,
      isDefaultPin: storedHash === DEFAULT_ADMIN_PIN_HASH,
    };
  }
  const envPasscode = process.env.ADMIN_PASSCODE ? String(process.env.ADMIN_PASSCODE) : null;
  if (envPasscode) {
    // Derive a deterministic token verification tag for signing sessions
    const envHash = `env:${sha256Hex(envPasscode)}`;
    return {
      pinHash: envHash,
      envPasscode,
      isDefaultPin: false,
    };
  }
  return {
    pinHash: DEFAULT_ADMIN_PIN_HASH,
    envPasscode: null,
    isDefaultPin: true,
  };
}

export function verifyPasscodeAgainstConfig(candidate, authConfig) {
  const input = String(candidate || "");
  if (!input) return false;
  if (authConfig.envPasscode !== null) {
    return timingSafeStrEqual(input, authConfig.envPasscode);
  }
  return verifyPinRecord(input, authConfig.pinHash);
}

function getSigningKey(pinHash) {
  const baseSecret =
    process.env.ADMIN_SESSION_SECRET ||
    getRedisTokenForKeyDerivation() ||
    "makzen-fallback-dev-secret";
  return crypto
    .createHmac("sha256", baseSecret)
    .update(`makzen-session-v1:${pinHash}`)
    .digest();
}

export function signSessionToken(pinHash) {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    iat: now,
    exp: now + SESSION_TTL_SECONDS,
    nonce: crypto.randomBytes(12).toString("hex"),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto
    .createHmac("sha256", getSigningKey(pinHash))
    .update(payloadB64)
    .digest("base64url");
  return `${payloadB64}.${sig}`;
}

export function verifySessionToken(token, pinHash) {
  if (!token || typeof token !== "string" || !token.includes(".")) return false;
  const [payloadB64, sig] = token.split(".");
  if (!payloadB64 || !sig) return false;

  const expectedSig = crypto
    .createHmac("sha256", getSigningKey(pinHash))
    .update(payloadB64)
    .digest("base64url");

  if (!timingSafeStrEqual(sig, expectedSig)) return false;

  try {
    const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
    const now = Math.floor(Date.now() / 1000);
    return typeof payload.exp === "number" && payload.exp > now;
  } catch {
    return false;
  }
}

export function readSessionCookie(req) {
  const header = req.headers?.cookie || "";
  const parts = header.split(";");
  for (const part of parts) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const name = part.slice(0, idx).trim();
    if (name === COOKIE_NAME) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

function isSecureRequest(req) {
  return (
    req.headers?.["x-forwarded-proto"] === "https" ||
    process.env.VERCEL === "1" ||
    process.env.NODE_ENV === "production"
  );
}

export function setSessionCookie(req, res, token) {
  const securePart = isSecureRequest(req) ? "; Secure" : "";
  res.setHeader(
    "Set-Cookie",
    `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Strict; Max-Age=${SESSION_TTL_SECONDS}${securePart}`
  );
}

export function clearSessionCookie(req, res) {
  const securePart = isSecureRequest(req) ? "; Secure" : "";
  res.setHeader(
    "Set-Cookie",
    `${COOKIE_NAME}=; HttpOnly; Path=/; SameSite=Strict; Max-Age=0${securePart}`
  );
}

export function getClientIp(req) {
  const fwd = req.headers?.["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.trim()) {
    return fwd.split(",")[0].trim();
  }
  return req.headers?.["x-real-ip"] || "unknown";
}

export async function getServerLockout(ip) {
  const safeIp = sha256Hex(String(ip || "unknown")).slice(0, 24);
  const record = await redisGetJson(`${LOCKOUT_KEY_PREFIX}${safeIp}`, null);
  if (!record) return { locked: false, remainingSeconds: 0, attempts: 0 };
  const now = Date.now();
  if (Number(record.lockedUntil || 0) > now) {
    return {
      locked: true,
      remainingSeconds: Math.ceil((record.lockedUntil - now) / 1000),
      attempts: Number(record.attempts || 0),
    };
  }
  return {
    locked: false,
    remainingSeconds: 0,
    attempts: Number(record.attempts || 0),
  };
}

export async function recordServerFailedAttempt(ip) {
  const safeIp = sha256Hex(String(ip || "unknown")).slice(0, 24);
  const key = `${LOCKOUT_KEY_PREFIX}${safeIp}`;
  const prev = await getServerLockout(ip);
  const attempts = prev.attempts + 1;
  let lockedUntil = 0;
  if (attempts >= MAX_ATTEMPTS) {
    const exp = attempts - MAX_ATTEMPTS;
    const lockSeconds = Math.min(BASE_LOCK_SECONDS * 2 ** exp, MAX_LOCK_SECONDS);
    lockedUntil = Date.now() + lockSeconds * 1000;
  }
  // Keep attempt state for 15 minutes
  await redisSetJson(key, { attempts, lockedUntil }, 900);
  return {
    locked: lockedUntil > Date.now(),
    remainingSeconds: lockedUntil > Date.now() ? Math.ceil((lockedUntil - Date.now()) / 1000) : 0,
    attempts,
  };
}

export async function clearServerLockout(ip) {
  const safeIp = sha256Hex(String(ip || "unknown")).slice(0, 24);
  await redisDel(`${LOCKOUT_KEY_PREFIX}${safeIp}`);
}

export async function readJsonBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") {
    try {
      return JSON.parse(req.body);
    } catch {
      return {};
    }
  }
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}
