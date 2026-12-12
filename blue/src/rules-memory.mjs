// Private, client and project rules held in Cloudflare Agent Memory instead of a growing config
// file. Runtime-agnostic: works with a Worker binding (env.MEMORY) or the REST API.
//
// A rule is one memory in the profile, in session "rules", whose content is:
//   ROYLE-RULE {"id":"no-client-x-in-org-y","ask":"Does this action ...?","effect":"gate","scope":"org-boundary","threshold":0.85}
// The "ask" is put to Clef 2 as a yes/no question about the action. Memory rules can only ADD
// restrictions (gate or deny). They can never allow something the floor or a pack refuses.
//
// recall() returns an LLM-written answer, so it is not used here. Rules are listed and read exactly,
// then cached for a short time. If memory is down the last good copy is served (stale-while-error).

export const RULES_SESSION = 'rules';
export const RULE_PREFIX = 'ROYLE-RULE ';
const ID_RE = /^[A-Za-z0-9_.-]{1,60}$/;
const SCOPE_RE = /^[a-z0-9][a-z0-9-]*$/;
const PROFILE_RE = /^[a-z0-9][a-z0-9:_-]{0,63}$/;

export function validProfile(name) {
  return PROFILE_RE.test(String(name));
}

/** Parse and validate one memory's content. Returns { rule } or { error }. */
export function parseRule(content, memoryId = '') {
  const text = String(content || '').trim();
  if (!text.startsWith(RULE_PREFIX)) return { error: 'not a rule', memoryId };
  let j;
  try {
    j = JSON.parse(text.slice(RULE_PREFIX.length));
  } catch (e) {
    return { error: `invalid JSON: ${e.message}`, memoryId };
  }
  if (!j || typeof j !== 'object') return { error: 'rule must be an object', memoryId };
  if (!ID_RE.test(j.id || '')) return { error: 'bad id (letters, digits, _ . - up to 60)', memoryId };
  if (typeof j.ask !== 'string' || j.ask.length < 8 || j.ask.length > 600) return { error: `${j.id}: ask must be 8-600 chars`, memoryId };
  const effect = j.effect === 'deny' ? 'deny' : 'gate';
  const scope = j.scope === undefined ? 'review' : j.scope;
  if (effect === 'gate' && !SCOPE_RE.test(scope)) return { error: `${j.id}: bad scope`, memoryId };
  const threshold = j.threshold === undefined ? 0.8 : Number(j.threshold);
  if (!(threshold >= 0.5 && threshold <= 0.99)) return { error: `${j.id}: threshold must be 0.5-0.99`, memoryId };
  const kinds = Array.isArray(j.kinds) ? j.kinds.filter((k) => ['shell', 'tool', 'http', 'text'].includes(k)) : null;
  return {
    rule: {
      id: j.id,
      ask: j.ask,
      effect,
      scope: effect === 'gate' ? scope : null,
      threshold,
      token: Boolean(j.token),
      kinds: kinds && kinds.length ? kinds : null,
      priority: Number.isFinite(j.priority) ? j.priority : 0,
      note: typeof j.note === 'string' ? j.note.slice(0, 200) : '',
      memoryId,
    },
  };
}

export function formatRule(rule) {
  const { id, ask, effect = 'gate', scope, threshold, token, kinds, priority, note } = rule;
  const body = { id, ask, effect, ...(effect === 'gate' ? { scope: scope || 'review' } : {}), ...(threshold !== undefined ? { threshold } : {}), ...(token ? { token: true } : {}), ...(kinds ? { kinds } : {}), ...(priority ? { priority } : {}), ...(note ? { note } : {}) };
  return RULE_PREFIX + JSON.stringify(body);
}

async function inBatches(items, size, fn) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
  return out;
}

/** Adapter over a Worker binding: env.MEMORY (an AgentMemoryNamespace). */
export function memoryFromBinding(ns) {
  return {
    async listRuleContents(profileName) {
      const profile = await ns.getProfile(profileName);
      const entries = [];
      let cursor;
      for (let page = 0; page < 20; page++) {
        const r = await profile.list({ limit: 500, sessionId: RULES_SESSION, ...(cursor ? { cursor } : {}) });
        entries.push(...r.memories);
        cursor = r.cursor;
        if (!cursor) break;
      }
      return inBatches(entries, 10, async (e) => {
        const m = await profile.get(e.id);
        return { id: e.id, content: m.content };
      });
    },
    async remember(profileName, content) {
      const profile = await ns.getProfile(profileName);
      return profile.remember({ content, sessionId: RULES_SESSION });
    },
  };
}

/** Adapter over the REST API (local CLI, or another account's namespace). */
export function memoryFromRest({ accountId, namespace, token, fetchImpl = fetch }) {
  const base = `https://api.cloudflare.com/client/v4/accounts/${accountId}/agent-memory/namespaces/${encodeURIComponent(namespace)}/profiles`;
  const call = async (url, init = {}) => {
    const res = await fetchImpl(url, { ...init, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers || {}) } });
    if (!res.ok) throw new Error(`agent-memory ${res.status}`);
    const j = await res.json();
    if (j.success === false) throw new Error(`agent-memory: ${(j.errors || []).map((e) => e.message).join('; ') || 'failed'}`);
    return j;
  };
  return {
    async listRuleContents(profileName) {
      const entries = [];
      let cursor;
      for (let page = 0; page < 20; page++) {
        const q = new URLSearchParams({ per_page: '100', session_id: RULES_SESSION });
        if (cursor) q.set('cursor', cursor);
        const j = await call(`${base}/${encodeURIComponent(profileName)}/memories?${q}`);
        entries.push(...(j.result || []));
        cursor = j.result_info?.cursor;
        if (!cursor || !(j.result || []).length) break;
      }
      return inBatches(entries, 8, async (e) => {
        const j = await call(`${base}/${encodeURIComponent(profileName)}/memories/${e.id}`);
        return { id: e.id, content: j.result.content };
      });
    },
    async remember(profileName, content) {
      const j = await call(`${base}/${encodeURIComponent(profileName)}/remember`, { method: 'POST', body: JSON.stringify({ content, sessionId: RULES_SESSION }) });
      return j.result;
    },
  };
}

/**
 * A cached rule loader. load(profiles) returns { rules, rejected, stale, errors }.
 * ttlMs: how long a profile's rules are trusted. On failure the last good copy is served.
 */
export function createRuleLoader(memory, { ttlMs = 120_000, now = () => Date.now() } = {}) {
  const cache = new Map();
  async function one(profile) {
    const hit = cache.get(profile);
    if (hit && now() - hit.at < ttlMs) return { ...hit.value, stale: false };
    try {
      const raw = await memory.listRuleContents(profile);
      const rules = [];
      const rejected = [];
      for (const r of raw) {
        const p = parseRule(r.content, r.id);
        if (p.rule) rules.push({ ...p.rule, profile });
        else if (p.error !== 'not a rule') rejected.push({ profile, memoryId: r.id, error: p.error });
      }
      const value = { rules, rejected };
      cache.set(profile, { at: now(), value });
      return { ...value, stale: false };
    } catch (e) {
      if (hit) return { ...hit.value, stale: true, error: e.message };
      return { rules: [], rejected: [], stale: false, error: e.message, unavailable: true };
    }
  }
  return {
    async load(profiles) {
      const list = [...new Set(profiles.filter(validProfile))];
      const parts = await Promise.all(list.map(one));
      const rules = parts.flatMap((p) => p.rules);
      // Duplicate ids across profiles: the first profile listed wins, so "global" cannot be shadowed by a client.
      const seen = new Set();
      const unique = rules.filter((r) => (seen.has(r.id) ? false : seen.add(r.id)));
      return {
        rules: unique,
        rejected: parts.flatMap((p) => p.rejected),
        stale: parts.some((p) => p.stale),
        unavailable: parts.length > 0 && parts.every((p) => p.unavailable),
        errors: parts.filter((p) => p.error).map((p) => p.error),
      };
    },
    clear: () => cache.clear(),
  };
}
