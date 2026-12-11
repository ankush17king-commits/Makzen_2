import { isRedisConfigured, redisGetJson } from "./_lib/redis.js";
import { DEFAULT_PUBLIC_SETTINGS, STORE_KEY, sanitizePublicSettings } from "./_lib/storeData.js";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store, max-age=0");

  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  if (!isRedisConfigured()) {
    return res.status(200).json({ configured: false });
  }

  try {
    const store = await redisGetJson(STORE_KEY, {});
    return res.status(200).json({
      configured: true,
      productOverrides: store?.productOverrides && typeof store.productOverrides === "object"
        ? store.productOverrides
        : {},
      settings: {
        ...DEFAULT_PUBLIC_SETTINGS,
        ...sanitizePublicSettings(store?.settings || {}),
      },
    });
  } catch (err) {
    console.error("GET /api/store failed:", err);
    return res.status(500).json({ error: "Failed to load store data" });
  }
}
