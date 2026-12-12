// Approval flags and signed tokens.
//
// A flag (`--approve send`) is a speed bump: an agent that controls its own argv can pass it.
// A token is HMAC-signed with a key that the agent's environment does not hold, so only the
// human (or a trusted minting step) can produce it. Rules marked `token: true`, or any rule
// when the policy sets `approval.require_token`, accept tokens only.
import { createHmac, createHash, timingSafeEqual } from 'node:crypto';

const SCOPE_RE = /^[a-z0-9][a-z0-9-]*$/;

export function actionHash(action) {
  const basis = JSON.stringify([
    action.kind || '',
    action.tool || '',
    action.command || '',
    action.args ?? null,
  ]);
  return createHash('sha256').update(basis).digest('hex').slice(0, 16);
}

function mac(key, scope, exp, bind) {
  return createHmac('sha256', key).update(`${scope}|${exp}|${bind}`).digest('hex').slice(0, 32);
}

/** Mint a token. bind '*' = any action in scope; otherwise an actionHash. */
export function mintToken({ key, scope, ttlSec = 600, bind = '*', now = Date.now() }) {
  if (!key) throw new Error('approval key required (ROYLE_APPROVAL_KEY)');
  if (!SCOPE_RE.test(scope)) throw new Error(`invalid scope: ${scope}`);
  const exp = Math.floor(now / 1000) + Math.max(1, Math.floor(ttlSec));
  return `rgb1.${scope}.${exp}.${bind}.${mac(key, scope, exp, bind)}`;
}

/** Verify a token. Returns { ok, scope?, reason? }. */
export function verifyToken(token, { key, action, now = Date.now() } = {}) {
  if (!key) return { ok: false, reason: 'no approval key configured' };
  const parts = String(token || '').split('.');
  if (parts.length !== 5 || parts[0] !== 'rgb1') return { ok: false, reason: 'malformed token' };
  const [, scope, expStr, bind, sig] = parts;
  if (!SCOPE_RE.test(scope)) return { ok: false, reason: 'malformed scope' };
  const exp = Number(expStr);
  if (!Number.isFinite(exp)) return { ok: false, reason: 'malformed expiry' };
  const want = Buffer.from(mac(key, scope, exp, bind));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return { ok: false, reason: 'bad signature' };
  if (Math.floor(now / 1000) > exp) return { ok: false, scope, reason: 'expired' };
  if (bind !== '*' && action && bind !== actionHash(action)) return { ok: false, scope, reason: 'token bound to a different action' };
  return { ok: true, scope };
}

/**
 * Build the approvals list the engine consumes.
 * flags: scopes from --approve / ROYLE_APPROVE. tokens: raw token strings.
 */
export function collectApprovals({ flags = [], tokens = [], key, action, now = Date.now() }) {
  const approvals = [];
  const rejected = [];
  for (const s of flags) {
    const scope = String(s).trim();
    if (scope && SCOPE_RE.test(scope)) approvals.push({ scope, via: 'flag' });
  }
  for (const t of tokens) {
    const v = verifyToken(t, { key, action, now });
    if (v.ok) approvals.push({ scope: v.scope, via: 'token' });
    else rejected.push({ scope: v.scope, reason: v.reason });
  }
  return { approvals, rejected };
}

export function splitList(v) {
  return String(v || '')
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}
