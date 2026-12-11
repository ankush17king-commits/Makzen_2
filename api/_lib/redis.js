function getRedisCredentials() {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || "";
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || "";
  return { url: url.replace(/\/+$/, ""), token };
}

export function isRedisConfigured() {
  const { url, token } = getRedisCredentials();
  return Boolean(url && token);
}

export function getRedisTokenForKeyDerivation() {
  return getRedisCredentials().token;
}

export async function redisCommand(args) {
  const { url, token } = getRedisCredentials();
  if (!url || !token) {
    throw new Error("Redis is not configured");
  }

  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(args),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Redis REST error ${res.status}: ${text}`);
  }

  const data = await res.json();
  if (data.error) {
    throw new Error(`Redis command error: ${data.error}`);
  }
  return data.result;
}

export async function redisGetJson(key, fallback) {
  const raw = await redisCommand(["GET", key]);
  if (raw === null || raw === undefined) return fallback;
  try {
    return typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    return fallback;
  }
}

export async function redisSetJson(key, value, ttlSeconds = null) {
  const serialized = JSON.stringify(value);
  if (ttlSeconds && ttlSeconds > 0) {
    return redisCommand(["SET", key, serialized, "EX", String(Math.ceil(ttlSeconds))]);
  }
  return redisCommand(["SET", key, serialized]);
}

export async function redisDel(key) {
  return redisCommand(["DEL", key]);
}
