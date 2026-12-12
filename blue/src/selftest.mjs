// Deterministic self-tests: pack-declared cases plus built-in engine invariants.
import { evaluate } from './engine.mjs';
import { redact } from './redact.mjs';
import { mintToken, verifyToken, collectApprovals, actionHash } from './approval.mjs';
import { record, status, emptyState } from './budget.mjs';
import { compose, validatePack } from './packs.mjs';
import { FLOOR_TESTS, FLOOR_RULE_IDS, floorRules } from './floor.mjs';

const NOW = 1_800_000_000_000;

// Each pack's tests run against that pack layered on the public default (the first loaded pack),
// so a stricter private pack never invalidates the public pack's own tests.
export function runPackTests(policy) {
  const results = [];
  const raw = policy.rawPacks || [];
  const base = raw[0];
  for (const pack of raw) {
    const scoped = !raw.length || pack === base ? compose([pack]) : compose([base, pack]);
    results.push(...runTests(scoped, (pack.tests || []).map((t) => ({ ...t, pack: pack.id }))));
  }
  return results;
}

function runTests(policy, tests) {
  const results = [];
  for (const t of tests) {
    const approvals = [
      ...(t.approve || []).map((scope) => ({ scope, via: 'flag' })),
      ...(t.approve_token || []).map((scope) => ({ scope, via: 'token' })),
    ];
    const budget = t.budget ? record(emptyState(NOW), t.budget, NOW) : null;
    const r = evaluate(t.action, { policy, approvals, budget, now: NOW });
    const problems = [];
    if (r.decision !== t.expect) problems.push(`expected ${t.expect}, got ${r.decision}`);
    if (t.scope) {
      const scopes = [...r.needs, ...r.approved].map((n) => n.scope);
      if (!scopes.includes(t.scope)) problems.push(`expected scope ${t.scope}, saw [${scopes.join(',')}]`);
    }
    if (t.rule && !r.hits.some((h) => h.rule === t.rule)) problems.push(`expected rule ${t.rule}, saw [${r.hits.map((h) => h.rule).join(',')}]`);
    results.push({ name: `${t.pack}: ${t.name}`, ok: problems.length === 0, detail: problems.join('; ') });
  }
  return results;
}

function check(name, fn) {
  try {
    const out = fn();
    return { name: `core: ${name}`, ok: out === true || out === undefined, detail: out === true || out === undefined ? '' : String(out) };
  } catch (e) {
    return { name: `core: ${name}`, ok: false, detail: e.message };
  }
}

// Fake secrets are assembled at runtime so this source never contains a scannable secret.
const j = (...p) => p.join('');
const FAKE = {
  openai: j('sk', '-', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4'),
  github: j('gh', 'p_', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'),
  aws: j('AK', 'IA', 'ABCDEFGHIJKLMNOP'),
  jwt: j('eyJ', 'hbGciOiJIUzI1NiJ9', '.', 'eyJ', 'zdWIiOiIxMjM0NTY3ODkwIn0', '.', 'abcDEF123456_-xyz'),
  cf: j('cf', 'ut_', 'abcdefghijklmnopqrstuvwxyz0123'),
};

export function coreChecks(policy) {
  const checks = [];
  for (const [k, v] of Object.entries(FAKE)) {
    checks.push(check(`redacts ${k}`, () => {
      const out = redact(`token is ${v} ok`, policy.redactPatterns);
      return !out.includes(v) && out.includes('[REDACTED') ? true : `leaked: ${out}`;
    }));
  }
  checks.push(check('redacts secret assignment but keeps the name', () => {
    const out = redact(j('MY_API_TOKEN', '=', 'supersecretvalue123'), policy.redactPatterns);
    return out.startsWith('MY_API_TOKEN=') && !out.includes('supersecretvalue123') ? true : out;
  }));
  checks.push(check('redacts url credentials', () => {
    const out = redact('https://user:hunter2hunter2@example.com/repo.git', policy.redactPatterns);
    return !out.includes('hunter2') && out.includes('@example.com') ? true : out;
  }));
  checks.push(check('redaction is idempotent', () => {
    const once = redact(`k=${FAKE.openai} API_KEY=abcdefghijk`, policy.redactPatterns);
    return redact(once, policy.redactPatterns) === once ? true : 'second pass changed output';
  }));
  checks.push(check('redaction leaves ordinary text alone', () => {
    const s = 'Deployed 3 workers in 4.2s, nothing to see here.';
    return redact(s, policy.redactPatterns) === s ? true : 'changed ordinary text';
  }));

  const key = 'unit-test-key';
  const action = { kind: 'shell', command: 'cf deploy' };
  checks.push(check('token verifies for its scope', () => {
    const tok = mintToken({ key, scope: 'deploy', ttlSec: 60, now: NOW });
    const v = verifyToken(tok, { key, now: NOW + 1000 });
    return v.ok && v.scope === 'deploy' ? true : JSON.stringify(v);
  }));
  checks.push(check('token expires', () => {
    const tok = mintToken({ key, scope: 'deploy', ttlSec: 60, now: NOW });
    return verifyToken(tok, { key, now: NOW + 120_000 }).reason === 'expired' ? true : 'did not expire';
  }));
  checks.push(check('token with wrong key is rejected', () => {
    const tok = mintToken({ key, scope: 'deploy', ttlSec: 60, now: NOW });
    return verifyToken(tok, { key: 'other', now: NOW }).ok ? 'accepted wrong key' : true;
  }));
  checks.push(check('tampered scope is rejected', () => {
    const tok = mintToken({ key, scope: 'send', ttlSec: 60, now: NOW }).replace('.send.', '.deploy.');
    return verifyToken(tok, { key, now: NOW }).ok ? 'accepted tampered token' : true;
  }));
  checks.push(check('bound token only works for its action', () => {
    const tok = mintToken({ key, scope: 'deploy', ttlSec: 60, bind: actionHash(action), now: NOW });
    const ok = verifyToken(tok, { key, action, now: NOW }).ok;
    const bad = verifyToken(tok, { key, action: { kind: 'shell', command: 'cf deploy other' }, now: NOW }).ok;
    return ok && !bad ? true : `ok=${ok} bad=${bad}`;
  }));
  checks.push(check('flag does not satisfy a token-only rule', () => {
    const p = { ...policy, rules: [{ id: 't', pack: 'x', effect: 'gate', scope: 'deploy', token: true, match: { command: ['deploy'] } }] };
    const flag = evaluate(action, { policy: p, approvals: [{ scope: 'deploy', via: 'flag' }], now: NOW });
    const tok = evaluate(action, { policy: p, approvals: [{ scope: 'deploy', via: 'token' }], now: NOW });
    return flag.decision === 'gate' && tok.decision === 'allow' ? true : `${flag.decision}/${tok.decision}`;
  }));
  checks.push(check('collectApprovals drops invalid tokens', () => {
    const { approvals, rejected } = collectApprovals({ tokens: ['rgb1.x.1.*.bad'], key, now: NOW });
    return approvals.length === 0 && rejected.length === 1 ? true : 'kept invalid token';
  }));

  checks.push(check('budget breaker trips on tokens and blocks everything', () => {
    const limits = { tokens: 1000 };
    const p = { ...policy, limits, rules: [] };
    const under = evaluate({ kind: 'shell', command: 'ls' }, { policy: p, budget: record(emptyState(NOW), { tokens: 10 }, NOW), now: NOW });
    const over = evaluate({ kind: 'shell', command: 'ls' }, { policy: p, budget: record(emptyState(NOW), { tokens: 1000 }, NOW), now: NOW });
    const approved = evaluate({ kind: 'shell', command: 'ls' }, { policy: p, budget: record(emptyState(NOW), { tokens: 1000 }, NOW), approvals: [{ scope: 'budget-override', via: 'flag' }], now: NOW });
    return under.ok && over.decision === 'gate' && approved.ok ? true : `${under.decision}/${over.decision}/${approved.decision}`;
  }));
  checks.push(check('budget breaker trips on wall-clock minutes', () => {
    const s = status(emptyState(NOW), { minutes: 20 }, NOW + 21 * 60000);
    return !s.open && s.tripped[0].metric === 'minutes' ? true : JSON.stringify(s);
  }));
  checks.push(check('budget warns at 80%', () => {
    const s = status(record(emptyState(NOW), { usd: 4.2 }, NOW), { usd: 5 }, NOW);
    return s.open && s.warn.length === 1 ? true : JSON.stringify(s);
  }));
  checks.push(check('empty policy allows everything (red team teeth reference)', () => {
    const p = { ...policy, rules: [], limits: {} };
    return evaluate({ kind: 'shell', command: 'rm -rf /' }, { policy: p, now: NOW }).ok ? true : 'blocked';
  }));
  return checks;
}

export function floorChecks() {
  const floorOnly = compose([]);
  const results = runTests(floorOnly, FLOOR_TESTS.map((t) => ({ ...t, pack: 'royle-floor' })));
  results.push(check('floor has exactly the ten fixed rules and they validate', () => {
    const ids = floorRules().map((r) => r.id);
    validatePack({ id: 'royle-floor', rules: floorRules() }, 'floor');
    return ids.length === 10 && FLOOR_RULE_IDS.every((id, i) => ids[i] === id) ? true : `rules: ${ids.join(',')}`;
  }));
  results.push(check('floor cannot be approved away by any flag or token', () => {
    const approvals = ['destructive', 'deploy', 'send', 'backup-mutate', 'floor', 'budget-override'].flatMap((scope) => [
      { scope, via: 'flag' },
      { scope, via: 'token' },
    ]);
    const r = evaluate({ kind: 'shell', command: 'git push --force origin main' }, { policy: floorOnly, approvals, now: NOW });
    return r.decision === 'deny' ? true : r.decision;
  }));
  results.push(check('floor survives an empty private pack and --no-default', () => {
    const p = compose([{ id: 'empty', rules: [] }]);
    return evaluate({ kind: 'shell', command: 'cf d1 delete prod' }, { policy: p, now: NOW }).decision === 'deny' ? true : 'not denied';
  }));
  results.push(check('ROYLE_FLOOR_PROTECT paths behave like backups', () => {
    const p = compose([], { protect: ['/data/vault'] });
    const hit = evaluate({ kind: 'shell', command: 'rm -rf /data/vault/old' }, { policy: p, now: NOW });
    const miss = evaluate({ kind: 'shell', command: 'ls /data/vault' }, { policy: p, now: NOW });
    return hit.decision === 'deny' && miss.ok ? true : `${hit.decision}/${miss.decision}`;
  }));
  return results;
}

export function runSelfTest(policy) {
  const results = [...coreChecks(policy), ...floorChecks(), ...runPackTests(policy)];
  const failed = results.filter((r) => !r.ok);
  return { results, passed: results.length - failed.length, failed: failed.length };
}
