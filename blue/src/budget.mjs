// Budget circuit breakers. Pure functions plus a tiny JSON state file.
import { mkdirSync, readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function emptyState(now = Date.now()) {
  return { started_ms: now, tokens: 0, usd: 0, calls: 0 };
}

export function record(state, { tokens = 0, usd = 0, calls = 0 } = {}, now = Date.now()) {
  const s = { ...(state || emptyState(now)) };
  s.tokens += Number(tokens) || 0;
  s.usd = Math.round((s.usd + (Number(usd) || 0)) * 1e6) / 1e6;
  s.calls += Number(calls) || 0;
  s.last_ms = now;
  return s;
}

/** limits: { tokens, usd, calls, minutes }. Missing limit = unlimited. */
export function status(state, limits = {}, now = Date.now(), warnAt = 0.8) {
  const s = state || emptyState(now);
  const used = {
    tokens: s.tokens,
    usd: s.usd,
    calls: s.calls,
    minutes: Math.round(((now - s.started_ms) / 60000) * 1000) / 1000,
  };
  const tripped = [];
  const warn = [];
  for (const [metric, limit] of Object.entries(limits)) {
    if (typeof limit !== 'number' || !(metric in used)) continue;
    if (used[metric] >= limit) tripped.push({ metric, used: used[metric], limit });
    else if (used[metric] >= limit * warnAt) warn.push({ metric, used: used[metric], limit });
  }
  return { used, tripped, warn, open: tripped.length === 0 };
}

/** Merge limits from several packs: the strictest (smallest) wins. */
export function mergeLimits(list) {
  const out = {};
  for (const l of list) {
    for (const [k, v] of Object.entries(l || {})) {
      if (typeof v !== 'number') continue;
      out[k] = k in out ? Math.min(out[k], v) : v;
    }
  }
  return out;
}

export function stateDir(env = process.env) {
  return env.ROYLE_GUARD_STATE || join(env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'royle-guard');
}

function stateFile(session, env) {
  const safe = String(session).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80);
  return join(stateDir(env), `budget-${safe}.json`);
}

export function loadState(session, env = process.env) {
  const f = stateFile(session, env);
  if (!existsSync(f)) return null;
  try {
    return JSON.parse(readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
}

export function saveState(session, state, env = process.env) {
  const f = stateFile(session, env);
  mkdirSync(stateDir(env), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(state));
  renameSync(tmp, f);
}

export function resetState(session, env = process.env) {
  saveState(session, emptyState(), env);
}
