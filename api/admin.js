import { isRedisConfigured, redisDel, redisGetJson, redisSetJson } from "./_lib/redis.js";
import {
  ADMIN_PIN_KEY,
  clearServerLockout,
  clearSessionCookie,
  createPinRecord,
  getActiveAuthConfig,
  getClientIp,
  getServerLockout,
  readJsonBody,
  readSessionCookie,
  recordServerFailedAttempt,
  setSessionCookie,
  signSessionToken,
  validateNewPasscode,
  verifyPasscodeAgainstConfig,
  verifySessionToken,
} from "./_lib/auth.js";
import {
  DEFAULT_PUBLIC_SETTINGS,
  ORDERS_KEY,
  STORE_KEY,
  sanitizeProductOverride,
  sanitizePublicSettings,
} from "./_lib/storeData.js";
import { buildOtpAuthUri, generateTotpSecret, verifyTotpCode } from "./_lib/totp.js";

const TOTP_SECRET_KEY = "makzen:admin:totp:secret";
const TOTP_PENDING_KEY = "makzen:admin:totp:pending";

async function loadAdminData() {
  const [store, orders, totpSecret] = await Promise.all([
    redisGetJson(STORE_KEY, {}),
    redisGetJson(ORDERS_KEY, []),
    redisGetJson(TOTP_SECRET_KEY, null),
  ]);
  return {
    totpEnabled: Boolean(totpSecret),
    productOverrides: store?.productOverrides && typeof store.productOverrides === "object"
      ? store.productOverrides
      : {},
    settings: {
      ...DEFAULT_PUBLIC_SETTINGS,
      ...sanitizePublicSettings(store?.settings || {}),
    },
    orders: Array.isArray(orders) ? orders : [],
  };
}

async function requirePriceOtp(req, otp) {
  const totpSecret = await redisGetJson(TOTP_SECRET_KEY, null);
  if (!totpSecret) {
    return {
      ok: false,
      status: 403,
      error: "Set up Authenticator OTP first before changing prices.",
      totpSetupRequired: true,
    };
  }

  const totpLockKey = `totp:${getClientIp(req)}`;
  const lockState = await getServerLockout(totpLockKey);
  if (lockState.locked) {
    return {
      ok: false,
      status: 429,
      error: `Too many invalid OTP attempts. Try again in ${lockState.remainingSeconds}s.`,
    };
  }

  if (!verifyTotpCode(totpSecret, otp)) {
    const nextLock = await recordServerFailedAttempt(totpLockKey);
    return {
      ok: false,
      status: 403,
      error: nextLock.locked
        ? `Too many invalid OTP attempts. Locked for ${nextLock.remainingSeconds}s.`
        : "Invalid 6-digit Authenticator OTP. Please enter the current code from your app.",
    };
  }

  await clearServerLockout(totpLockKey);
  return { ok: true };
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store, max-age=0");

  if (!isRedisConfigured()) {
    return res.status(200).json({ configured: false, authenticated: false });
  }

  try {
    const authConfig = await getActiveAuthConfig();
    const token = readSessionCookie(req);
    const isAuthed = verifySessionToken(token, authConfig.pinHash);

    if (req.method === "GET") {
      if (!isAuthed) {
        return res.status(200).json({ configured: true, authenticated: false });
      }
      const data = await loadAdminData();
      return res.status(200).json({
        configured: true,
        authenticated: true,
        isDefaultPin: authConfig.isDefaultPin,
        ...data,
      });
    }

    if (req.method !== "POST") {
      return res.status(405).json({ error: "Method not allowed" });
    }

    const body = await readJsonBody(req);
    const action = body?.action;

    if (action === "logout") {
      clearSessionCookie(req, res);
      return res.status(200).json({ ok: true });
    }

    if (action === "login") {
      const ip = getClientIp(req);
      const lockState = await getServerLockout(ip);
      if (lockState.locked) {
        return res.status(429).json({
          error: `Too many failed attempts. Try again in ${lockState.remainingSeconds}s.`,
          lockout: lockState,
        });
      }

      const valid = verifyPasscodeAgainstConfig(body?.passcode, authConfig);
      if (!valid) {
        const nextLock = await recordServerFailedAttempt(ip);
        return res.status(401).json({
          error: nextLock.locked
            ? `Too many failed attempts. Locked for ${nextLock.remainingSeconds}s.`
            : "Incorrect passcode.",
          lockout: nextLock,
        });
      }

      await clearServerLockout(ip);
      const sessionToken = signSessionToken(authConfig.pinHash);
      setSessionCookie(req, res, sessionToken);
      const data = await loadAdminData();
      return res.status(200).json({
        ok: true,
        configured: true,
        authenticated: true,
        isDefaultPin: authConfig.isDefaultPin,
        ...data,
      });
    }

    // All remaining actions require a valid signed admin session cookie
    if (!isAuthed) {
      return res.status(401).json({ error: "Admin session expired. Please log in again." });
    }

    if (action === "changePasscode") {
      const currentOk = verifyPasscodeAgainstConfig(body?.currentPasscode, authConfig);
      if (!currentOk) {
        return res.status(400).json({ error: "Current passcode is incorrect." });
      }
      const validationErr = validateNewPasscode(body?.newPasscode);
      if (validationErr) {
        return res.status(400).json({ error: validationErr });
      }
      const newHash = createPinRecord(String(body.newPasscode).trim());
      await redisSetJson(ADMIN_PIN_KEY, newHash);
      const rotatedToken = signSessionToken(newHash);
      setSessionCookie(req, res, rotatedToken);
      return res.status(200).json({ ok: true, isDefaultPin: false });
    }

    if (action === "beginTotpSetup") {
      const existing = await redisGetJson(TOTP_SECRET_KEY, null);
      if (existing) {
        return res.status(400).json({ error: "Authenticator OTP is already enabled. Disable it first to reset." });
      }
      const secret = generateTotpSecret();
      await redisSetJson(TOTP_PENDING_KEY, { secret }, 600);
      return res.status(200).json({
        ok: true,
        secret,
        otpauthUri: buildOtpAuthUri(secret),
      });
    }

    if (action === "confirmTotpSetup") {
      const pending = await redisGetJson(TOTP_PENDING_KEY, null);
      if (!pending?.secret) {
        return res.status(400).json({ error: "OTP setup expired. Please start setup again." });
      }
      if (!verifyTotpCode(pending.secret, body?.otp)) {
        return res.status(400).json({ error: "Invalid 6-digit OTP code. Make sure your device clock is accurate and try again." });
      }
      await Promise.all([
        redisSetJson(TOTP_SECRET_KEY, pending.secret),
        redisDel(TOTP_PENDING_KEY),
      ]);
      return res.status(200).json({ ok: true, totpEnabled: true });
    }

    if (action === "disableTotp") {
      const existing = await redisGetJson(TOTP_SECRET_KEY, null);
      if (!existing) {
        return res.status(200).json({ ok: true, totpEnabled: false });
      }
      if (!verifyPasscodeAgainstConfig(body?.passcode, authConfig)) {
        return res.status(400).json({ error: "Current admin passcode is incorrect." });
      }
      if (!verifyTotpCode(existing, body?.otp)) {
        return res.status(400).json({ error: "Current 6-digit Authenticator OTP is incorrect." });
      }
      await redisDel(TOTP_SECRET_KEY);
      return res.status(200).json({ ok: true, totpEnabled: false });
    }

    if (action === "updateProduct") {
      const productId = String(body?.productId || "").trim();
      if (!productId) return res.status(400).json({ error: "Missing productId" });
      const changes = sanitizeProductOverride(body?.changes || {});
      if (changes.price !== undefined || changes.mrp !== undefined) {
        const otpCheck = await requirePriceOtp(req, body?.otp);
        if (!otpCheck.ok) {
          return res.status(otpCheck.status).json({
            error: otpCheck.error,
            totpSetupRequired: Boolean(otpCheck.totpSetupRequired),
          });
        }
      }
      const store = await redisGetJson(STORE_KEY, {});
      const overrides = { ...(store?.productOverrides || {}) };
      overrides[productId] = { ...(overrides[productId] || {}), ...changes };
      await redisSetJson(STORE_KEY, { ...store, productOverrides: overrides });
      return res.status(200).json({ ok: true, productOverrides: overrides });
    }

    if (action === "toggleProductStock") {
      const productId = String(body?.productId || "").trim();
      if (!productId) return res.status(400).json({ error: "Missing productId" });
      const store = await redisGetJson(STORE_KEY, {});
      const overrides = { ...(store?.productOverrides || {}) };
      const current = overrides[productId]?.inStock !== undefined ? overrides[productId].inStock : true;
      overrides[productId] = { ...(overrides[productId] || {}), inStock: !current };
      await redisSetJson(STORE_KEY, { ...store, productOverrides: overrides });
      return res.status(200).json({ ok: true, productOverrides: overrides });
    }

    if (action === "deleteProduct") {
      const productId = String(body?.productId || "").trim();
      if (!productId) return res.status(400).json({ error: "Missing productId" });
      const store = await redisGetJson(STORE_KEY, {});
      const overrides = { ...(store?.productOverrides || {}) };
      overrides[productId] = { ...(overrides[productId] || {}), deleted: true };
      await redisSetJson(STORE_KEY, { ...store, productOverrides: overrides });
      return res.status(200).json({ ok: true, productOverrides: overrides });
    }

    if (action === "resetProductOverrides") {
      const otpCheck = await requirePriceOtp(req, body?.otp);
      if (!otpCheck.ok) {
        return res.status(otpCheck.status).json({
          error: otpCheck.error,
          totpSetupRequired: Boolean(otpCheck.totpSetupRequired),
        });
      }
      const store = await redisGetJson(STORE_KEY, {});
      await redisSetJson(STORE_KEY, { ...store, productOverrides: {} });
      return res.status(200).json({ ok: true, productOverrides: {} });
    }

    if (action === "updateSettings") {
      const clean = sanitizePublicSettings(body?.settings || {});
      const store = await redisGetJson(STORE_KEY, {});
      const nextSettings = {
        ...DEFAULT_PUBLIC_SETTINGS,
        ...sanitizePublicSettings(store?.settings || {}),
        ...clean,
      };
      await redisSetJson(STORE_KEY, { ...store, settings: nextSettings });
      return res.status(200).json({ ok: true, settings: nextSettings });
    }

    if (action === "addOrder") {
      const order = body?.order;
      if (!order) return res.status(400).json({ error: "Missing order" });
      const existing = await redisGetJson(ORDERS_KEY, []);
      const list = Array.isArray(existing) ? existing : [];
      const newOrder = {
        id: order.orderId || `MKZ-${Math.floor(100000 + Math.random() * 900000)}`,
        status: "Pending Payment",
        createdAt: new Date().toISOString(),
        ...order,
      };
      const updated = [newOrder, ...list].slice(0, 500);
      await redisSetJson(ORDERS_KEY, updated);
      return res.status(200).json({ ok: true, orders: updated });
    }

    if (action === "updateOrderStatus") {
      const { orderId, status } = body || {};
      const existing = await redisGetJson(ORDERS_KEY, []);
      const list = Array.isArray(existing) ? existing : [];
      const updated = list.map((o) =>
        o.orderId === orderId || o.id === orderId ? { ...o, status } : o
      );
      await redisSetJson(ORDERS_KEY, updated);
      return res.status(200).json({ ok: true, orders: updated });
    }

    if (action === "deleteOrder") {
      const { orderId } = body || {};
      const existing = await redisGetJson(ORDERS_KEY, []);
      const list = Array.isArray(existing) ? existing : [];
      const updated = list.filter((o) => o.orderId !== orderId && o.id !== orderId);
      await redisSetJson(ORDERS_KEY, updated);
      return res.status(200).json({ ok: true, orders: updated });
    }

    if (action === "clearAllOrders") {
      await redisSetJson(ORDERS_KEY, []);
      return res.status(200).json({ ok: true, orders: [] });
    }

    return res.status(400).json({ error: "Unknown action" });
  } catch (err) {
    console.error("Admin API error:", err);
    return res.status(500).json({ error: "Internal server error" });
  }
}
