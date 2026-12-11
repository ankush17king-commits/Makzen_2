const SESSION_STORAGE_KEY = "makzen_admin_session_v2";
const LOCKOUT_STORAGE_KEY = "makzen_admin_lockout_v1";
export const LEGACY_AUTH_KEY = "makzen_admin_authenticated_v1";

export const DEFAULT_ADMIN_PIN_HASH =
  "mkz_v1_salt:3dc37327458c9a12daeae85579d6dc2951207936f1442817b67d6f63a11a0072";

export const SESSION_IDLE_TIMEOUT_MS = 15 * 60 * 1000; // 15 minutes of inactivity
export const SESSION_MAX_AGE_MS = 2 * 60 * 60 * 1000; // 2 hours hard limit

const MAX_ATTEMPTS_BEFORE_LOCK = 5;
const BASE_LOCKOUT_SECONDS = 30;
const MAX_LOCKOUT_SECONDS = 300;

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

/**
 * Pure-JS SHA-256 fallback for non-secure HTTP contexts (e.g. LAN mobile testing)
 * where window.crypto.subtle is unavailable.
 */
function sha256Fallback(message) {
  const utf8 = new TextEncoder().encode(message);
  const words = [];
  for (let i = 0; i < utf8.length; i++) {
    words[i >> 2] |= utf8[i] << (24 - (i % 4) * 8);
  }
  const bitLen = utf8.length * 8;
  words[bitLen >> 5] |= 0x80 << (24 - (bitLen % 32));
  words[(((bitLen + 64) >> 9) << 4) + 15] = bitLen;

  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  const H = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ];

  const rotr = (n, x) => (x >>> n) | (x << (32 - n));
  const W = new Array(64);

  for (let i = 0; i < words.length; i += 16) {
    let [a, b, c, d, e, f, g, h] = H;
    for (let t = 0; t < 64; t++) {
      if (t < 16) {
        W[t] = words[i + t] | 0;
      } else {
        const s0 = rotr(7, W[t - 15]) ^ rotr(18, W[t - 15]) ^ (W[t - 15] >>> 3);
        const s1 = rotr(17, W[t - 2]) ^ rotr(19, W[t - 2]) ^ (W[t - 2] >>> 10);
        W[t] = (W[t - 16] + s0 + W[t - 7] + s1) | 0;
      }
      const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[t] + W[t]) | 0;
      const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) | 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) | 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) | 0;
    }
    H[0] = (H[0] + a) | 0;
    H[1] = (H[1] + b) | 0;
    H[2] = (H[2] + c) | 0;
    H[3] = (H[3] + d) | 0;
    H[4] = (H[4] + e) | 0;
    H[5] = (H[5] + f) | 0;
    H[6] = (H[6] + g) | 0;
    H[7] = (H[7] + h) | 0;
  }

  return H.map((x) => (x >>> 0).toString(16).padStart(8, "0")).join("");
}

/**
 * Compute SHA-256 hex digest using Web Crypto when available, falling back to pure JS.
 */
export async function sha256Hex(message) {
  if (typeof globalThis !== "undefined" && globalThis.crypto?.subtle) {
    const data = new TextEncoder().encode(message);
    const buf = await globalThis.crypto.subtle.digest("SHA-256", data);
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }
  return sha256Fallback(message);
}

function generateHexNonce(byteLength = 16) {
  if (typeof globalThis !== "undefined" && globalThis.crypto?.getRandomValues) {
    const bytes = new Uint8Array(byteLength);
    globalThis.crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  let out = "";
  for (let i = 0; i < byteLength * 2; i++) {
    out += Math.floor(Math.random() * 16).toString(16);
  }
  return out;
}

function constantTimeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Create a salted SHA-256 record ("<salt>:<hash>") for storing a PIN/passcode.
 */
export async function createPinRecord(pin) {
  const salt = generateHexNonce(16);
  const hash = await sha256Hex(`${salt}:${pin}`);
  return `${salt}:${hash}`;
}

/**
 * Verify a candidate PIN/passcode against a stored "<salt>:<hash>" record.
 */
export async function verifyPin(pin, storedRecord) {
  if (!pin || !storedRecord || !storedRecord.includes(":")) return false;
  const idx = storedRecord.indexOf(":");
  const salt = storedRecord.slice(0, idx);
  const expectedHash = storedRecord.slice(idx + 1);
  if (!salt || !expectedHash) return false;
  const actualHash = await sha256Hex(`${salt}:${pin}`);
  return constantTimeEqual(actualHash, expectedHash);
}

/**
 * Validate new passcode strength (min 6 characters, rejects common/trivial patterns).
 */
export function validateNewPasscode(pin) {
  const trimmed = (pin || "").trim();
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

export function getLockoutState() {
  try {
    const raw = localStorage.getItem(LOCKOUT_STORAGE_KEY);
    if (!raw) return { locked: false, remainingSeconds: 0, attempts: 0 };
    const parsed = JSON.parse(raw);
    const now = Date.now();
    const lockedUntil = Number(parsed.lockedUntil || 0);
    if (lockedUntil > now) {
      return {
        locked: true,
        remainingSeconds: Math.ceil((lockedUntil - now) / 1000),
        attempts: Number(parsed.attempts || 0),
      };
    }
    return {
      locked: false,
      remainingSeconds: 0,
      attempts: Number(parsed.attempts || 0),
    };
  } catch {
    return { locked: false, remainingSeconds: 0, attempts: 0 };
  }
}

export function recordFailedAttempt() {
  const prev = getLockoutState();
  const attempts = prev.attempts + 1;
  let lockedUntil = 0;
  if (attempts >= MAX_ATTEMPTS_BEFORE_LOCK) {
    const exponent = attempts - MAX_ATTEMPTS_BEFORE_LOCK;
    const durationSec = Math.min(BASE_LOCKOUT_SECONDS * 2 ** exponent, MAX_LOCKOUT_SECONDS);
    lockedUntil = Date.now() + durationSec * 1000;
  }
  try {
    localStorage.setItem(LOCKOUT_STORAGE_KEY, JSON.stringify({ attempts, lockedUntil }));
  } catch {
    // Ignore storage quota errors
  }
  return getLockoutState();
}

export function clearFailedAttempts() {
  try {
    localStorage.removeItem(LOCKOUT_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export async function createAdminSession(pinHash) {
  const now = Date.now();
  const expiresAt = now + SESSION_MAX_AGE_MS;
  const nonce = generateHexNonce(16);
  const sig = await sha256Hex(`${nonce}:${expiresAt}:${pinHash}`);
  const payload = { nonce, expiresAt, lastActiveAt: now, sig };
  try {
    sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage errors
  }
  return payload;
}

export async function validateAdminSession(pinHash) {
  if (!pinHash) return false;
  try {
    const raw = sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    const now = Date.now();
    if (!parsed.nonce || !parsed.expiresAt || !parsed.sig) return false;
    if (now >= Number(parsed.expiresAt)) {
      clearAdminSession();
      return false;
    }
    if (now - Number(parsed.lastActiveAt || 0) >= SESSION_IDLE_TIMEOUT_MS) {
      clearAdminSession();
      return false;
    }
    const expectedSig = await sha256Hex(`${parsed.nonce}:${parsed.expiresAt}:${pinHash}`);
    if (!constantTimeEqual(parsed.sig, expectedSig)) {
      clearAdminSession();
      return false;
    }
    return true;
  } catch {
    clearAdminSession();
    return false;
  }
}

export function touchAdminSession() {
  try {
    const raw = sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    parsed.lastActiveAt = Date.now();
    sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(parsed));
  } catch {
    // Ignore storage errors
  }
}

export function clearAdminSession() {
  try {
    sessionStorage.removeItem(SESSION_STORAGE_KEY);
    localStorage.removeItem(LEGACY_AUTH_KEY);
  } catch {
    // Ignore storage errors
  }
}
