/**
 * RoyleGuard Blue — the provider limits table and the request pacer.
 *
 * One table per provider + model: requests per minute, tokens per minute, daily token and
 * USD caps. Every provider has limits; a limit is a property of the user's own account on
 * that provider, so pacing is always keyed by account + provider + model.
 *
 * Zero dependencies, pure arithmetic. The same code runs in:
 *   - the pi extension (in-loop, before every model request),
 *   - the shared gateway client (non-pi callers),
 *   - ORAL's own instance (its own account + gateway "my-gateway", no Alfred.report state).
 *
 * Sources are recorded per row. Where a provider publishes no number we record a
 * conservative house ceiling and say so — never pretend it is the provider's limit.
 */

export const LIMITS_VERSION = 1;

/** Conservative ceiling for a provider+model that is not in the table yet. */
export const UNKNOWN_LIMITS = {
  rpm: 10,
  windowMs: 60_000,
  tokensPerMin: null,
  dailyTokens: null,
  dailyUsd: null,
  source: "conservative default (no published limit recorded)",
};

/**
 * The table. Key format: `<provider>/<model>` or `<provider>/*` (provider default).
 * `rpm` is requests per rolling `windowMs`; `tokensPerMin` / `daily*` are caps Blue also
 * enforces when set (null = not published / not enforced here).
 */
export const LIMITS_TABLE = {
  "workers-ai/@cf/deepseek-ai/deepseek-v4.1-flash-1214": {
    provider: "workers-ai",
    model: "@cf/deepseek-ai/deepseek-v4.1-flash-1214",
    rpm: 20,
    windowMs: 60_000,
    tokensPerMin: null,
    dailyTokens: null,
    dailyUsd: null,
    source: "Cloudflare Workers Paid model limits: 20 inference requests/min per account per model",
  },
  "workers-ai/@cf/deepseek-ai/deepseek-v4.1-flash-1017": {
    provider: "workers-ai",
    model: "@cf/deepseek-ai/deepseek-v4.1-flash-1017",
    rpm: 20,
    windowMs: 60_000,
    tokensPerMin: null,
    dailyTokens: null,
    dailyUsd: null,
    source: "same Workers AI per-model request limit as 1214 (retired model, kept for old logs)",
  },
  "workers-ai/*": {
    provider: "workers-ai",
    model: "*",
    rpm: 20,
    windowMs: 60_000,
    tokensPerMin: null,
    dailyTokens: null,
    dailyUsd: null,
    source: "Workers AI per-account per-model request ceiling; 20/min is the paid-tier floor",
  },
  "kaggle/qwen4": {
    provider: "kaggle",
    model: "qwen4",
    rpm: 30,
    windowMs: 60_000,
    tokensPerMin: null,
    dailyTokens: null,
    dailyUsd: null,
    source: "free self-hosted Kaggle lane behind qwen4-router; ceiling protects the node, not a paid account",
  },
  "mimo/*": {
    provider: "mimo",
    model: "*",
    rpm: 20,
    windowMs: 60_000,
    tokensPerMin: null,
    dailyTokens: null,
    dailyUsd: null,
    source: "conservative house ceiling (MiMo publishes no per-minute figure we have recorded)",
  },
  "kaggle/*": {
    provider: "kaggle",
    model: "*",
    rpm: 30,
    windowMs: 60_000,
    tokensPerMin: null,
    dailyTokens: null,
    dailyUsd: null,
    source: "free self-hosted lane ceiling",
  },
  "openai/*": {
    provider: "openai",
    model: "*",
    rpm: 60,
    windowMs: 60_000,
    tokensPerMin: null,
    dailyTokens: null,
    dailyUsd: null,
    source: "conservative house ceiling; raise per account tier when the published tier is known",
  },
  "anthropic/*": {
    provider: "anthropic",
    model: "*",
    rpm: 60,
    windowMs: 60_000,
    tokensPerMin: null,
    dailyTokens: null,
    dailyUsd: null,
    source: "conservative house ceiling; raise per account tier when the published tier is known",
  },
};

/** Normalise "workers-ai/@cf/deepseek-ai/deepseek-v4.1-flash-1214" or a bare model id. */
export function parseModelId(modelId) {
  const raw = String(modelId ?? "").trim();
  if (!raw) return { provider: "unknown", model: "unknown" };
  if (raw.startsWith("@cf/") || raw.startsWith("@hf/")) return { provider: "workers-ai", model: raw };
  const slash = raw.indexOf("/");
  if (slash > 0) return { provider: raw.slice(0, slash), model: raw.slice(slash + 1) };
  if (raw === "qwen4") return { provider: "kaggle", model: "qwen4" };
  return { provider: "unknown", model: raw };
}

/**
 * The limits for a model on a provider. Exact row first, then the provider's `*` row, then
 * the conservative unknown default. A caller may pass an override (e.g. a user's own
 * account tier) which wins over the table.
 */
export function limitsFor(modelId, { provider: providerHint, override } = {}) {
  const parsed = parseModelId(modelId);
  const provider = providerHint || parsed.provider;
  const model = parsed.model;
  const exact = LIMITS_TABLE[`${provider}/${model}`];
  const wildcard = LIMITS_TABLE[`${provider}/*`];
  const row = exact || wildcard || { ...UNKNOWN_LIMITS, provider, model };
  return {
    ...UNKNOWN_LIMITS,
    ...row,
    provider,
    model,
    key: exact ? `${provider}/${model}` : wildcard ? `${provider}/*` : "default",
    ...(override || {}),
  };
}

/** File-safe key for one account + provider + model bucket. */
export function bucketKey(account, provider, model) {
  const safe = (s) => String(s ?? "default").replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 120) || "default";
  return `${safe(account)}__${safe(provider)}__${safe(model)}`;
}

/** Bucket state. `hits` are request start times in the rolling window. */
export function newBucket(now = Date.now()) {
  return {
    version: LIMITS_VERSION,
    hits: [],
    cooldownUntil: 0,
    requests: 0,
    waits: 0,
    waitedMs: 0,
    rateLimited: 0,
    updatedAt: now,
  };
}

/**
 * May a request go out now, or how long must it wait?
 * Returns { allow, waitMs, reason, inWindow, rpm }.
 */
export function checkBucket(bucket, now, limits) {
  const rpm = Math.max(1, Math.floor(Number(limits?.rpm) || UNKNOWN_LIMITS.rpm));
  const windowMs = Number(limits?.windowMs) || 60_000;
  const raw = Array.isArray(bucket?.hits) ? bucket.hits : [];
  const hits = raw.filter((t) => Number.isFinite(t) && t > now - windowMs && t <= now + 1_000);
  const cooldownUntil = Number(bucket?.cooldownUntil) || 0;
  if (cooldownUntil > now) {
    return { allow: false, waitMs: cooldownUntil - now, reason: "429_cooldown", inWindow: hits.length, rpm, windowMs };
  }
  if (hits.length >= rpm) {
    const oldest = Math.min(...hits);
    return { allow: false, waitMs: Math.max(1, oldest + windowMs - now), reason: "rpm_window", inWindow: hits.length, rpm, windowMs };
  }
  return { allow: true, waitMs: 0, reason: "ok", inWindow: hits.length, rpm, windowMs };
}

/** Spend one slot. */
export function recordRequest(bucket, now, limits) {
  const windowMs = Number(limits?.windowMs) || 60_000;
  const hits = (Array.isArray(bucket?.hits) ? bucket.hits : []).filter(
    (t) => Number.isFinite(t) && t > now - windowMs && t <= now + 1_000,
  );
  hits.push(now);
  hits.sort((a, b) => a - b);
  return {
    ...newBucket(now),
    ...bucket,
    hits,
    requests: (Number(bucket?.requests) || 0) + 1,
    updatedAt: now,
  };
}

/** An upstream 429: clear the window and cool the whole account+provider+model down. */
export function record429(bucket, now, retryAfterMs, limits) {
  const windowMs = Number(limits?.windowMs) || 60_000;
  const fallback = Number(limits?.cooldownMs) || windowMs;
  const cooldown =
    Number.isFinite(retryAfterMs) && retryAfterMs > 0
      ? Math.min(Math.max(retryAfterMs, 1_000), windowMs)
      : Math.min(fallback, windowMs);
  return {
    ...newBucket(now),
    ...bucket,
    hits: [],
    cooldownUntil: Math.max(Number(bucket?.cooldownUntil) || 0, now + cooldown),
    rateLimited: (Number(bucket?.rateLimited) || 0) + 1,
    updatedAt: now,
  };
}

/** One line for /guard, the AAR and a halt note. */
export function bucketLine(bucket, now, limits) {
  const c = checkBucket(bucket, now, limits);
  const state = c.allow ? "clear" : `waiting ${Math.ceil(c.waitMs / 1000)}s (${c.reason})`;
  return `pacer ${limits?.key ?? "default"}: ${c.inWindow}/${c.rpm} req in ${Math.round(c.windowMs / 1000)}s · ${state} · 429s ${Number(bucket?.rateLimited) || 0} · waits ${Number(bucket?.waits) || 0} (${Math.round((Number(bucket?.waitedMs) || 0) / 1000)}s)`;
}

/** Print the table: `node blue/src/limits.mjs [--json]`. */
if (import.meta.url === `file://${process.argv[1]}`) {
  const rows = Object.entries(LIMITS_TABLE).map(([key, row]) => ({
    key,
    rpm: row.rpm,
    windowMs: row.windowMs,
    tokensPerMin: row.tokensPerMin,
    dailyTokens: row.dailyTokens,
    dailyUsd: row.dailyUsd,
    source: row.source,
  }));
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify({ version: LIMITS_VERSION, unknown: UNKNOWN_LIMITS, rows }, null, 2));
  } else {
    console.log(`RoyleGuard limits table v${LIMITS_VERSION}`);
    for (const r of rows) {
      console.log(`${r.key.padEnd(58)} ${String(r.rpm).padStart(3)} rpm/${r.windowMs / 1000}s  ${r.source}`);
    }
  }
}
