import { isRedisConfigured, redisGetJson, redisSetJson } from "./_lib/redis.js";
import { readJsonBody } from "./_lib/auth.js";
import { ORDERS_KEY } from "./_lib/storeData.js";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store, max-age=0");

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  if (!isRedisConfigured()) {
    return res.status(200).json({ ok: true, configured: false });
  }

  try {
    const body = await readJsonBody(req);
    const order = body?.order;
    if (!order || !Array.isArray(order.items) || order.items.length === 0) {
      return res.status(400).json({ error: "Invalid order payload" });
    }
    if (!order.customer?.name || !order.customer?.phone) {
      return res.status(400).json({ error: "Customer name and phone are required" });
    }

    const newOrder = {
      id: order.orderId || `MKZ-${Math.floor(100000 + Math.random() * 900000)}`,
      status: "Pending Payment",
      createdAt: new Date().toISOString(),
      ...order,
    };

    const existing = await redisGetJson(ORDERS_KEY, []);
    const list = Array.isArray(existing) ? existing : [];
    const updated = [newOrder, ...list].slice(0, 500);
    await redisSetJson(ORDERS_KEY, updated);

    return res.status(200).json({ ok: true, configured: true, order: newOrder });
  } catch (err) {
    console.error("POST /api/orders failed:", err);
    return res.status(500).json({ error: "Failed to save order" });
  }
}
