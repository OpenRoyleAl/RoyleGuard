// Royle Guard Worker: static site + a small API.
//   /api/health        public     what is running, nothing sensitive
//   /api/blue/check    bearer     floor + packs + Clef 2 + rules from Agent Memory
//   /api/blue/redact   bearer     mask secrets in text
//   /api/red/grade     bearer     Clef 2 grades an output against a rubric
//   /api/rules         bearer     list (GET) or add (POST) memory rules
// Everything else is the static auditor site, served from assets.
//
// Advisory by design: the Worker returns a decision and what approval it needs. It never accepts
// approvals itself, so there is nothing for a caller to self-approve.
import defaultPack from '../blue/packs/default.json' with { type: 'json' };
import budgetPack from '../blue/packs/budget.json' with { type: 'json' };
import { compose } from '../blue/src/compose.mjs';
import { decide } from '../blue/src/guard.mjs';
import { redact } from '../blue/src/redact.mjs';
import { FLOOR_RULE_IDS } from '../blue/src/floor.mjs';
import { CLEF_MODEL } from '../blue/src/clef.mjs';
import { createRuleLoader, memoryFromBinding, parseRule, formatRule, validProfile } from '../blue/src/rules-memory.mjs';
import { gradeRubric } from '../red/src/grade.mjs';

const policy = compose([defaultPack, budgetPack]);
const MAX_BODY = 24 * 1024 * 1024; // up to 32 images
const DEFAULT_PROFILES = ['global', 'openroyleal'];

const json = (body, status = 200, extra = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra } });

async function sha(s) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
}

async function authorised(request, env) {
  const want = env.ROYLE_API_TOKEN;
  const got = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!want || !got) return false;
  const [a, b] = await Promise.all([sha(want), sha(got)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

// Per-isolate soft limiter: stops a runaway caller from burning Workers AI tokens. Not a security boundary.
const hits = [];
function overLimit(now = Date.now(), perMinute = 120) {
  while (hits.length && now - hits[0] > 60_000) hits.shift();
  if (hits.length >= perMinute) return true;
  hits.push(now);
  return false;
}

// One rule cache per bound namespace, kept for the life of the isolate.
const loaders = new WeakMap();
function getLoader(env) {
  if (!env.MEMORY) return null;
  if (!loaders.has(env.MEMORY)) loaders.set(env.MEMORY, createRuleLoader(memoryFromBinding(env.MEMORY), { ttlMs: 120_000 }));
  return loaders.get(env.MEMORY);
}
const allowedProfiles = (env) => (env.ROYLE_PROFILES || DEFAULT_PROFILES.join(',')).split(',').map((s) => s.trim()).filter(Boolean);
const runner = (env) => (env.AI ? (input) => env.AI.run(CLEF_MODEL, input) : null);

async function readJson(request) {
  const len = Number(request.headers.get('content-length') || 0);
  if (len > MAX_BODY) throw Object.assign(new Error('body too large'), { status: 413 });
  try {
    return await request.json();
  } catch {
    throw Object.assign(new Error('invalid JSON'), { status: 400 });
  }
}

function pickProfiles(env, requested) {
  const allow = new Set(allowedProfiles(env));
  const want = Array.isArray(requested) && requested.length ? requested : DEFAULT_PROFILES;
  const bad = want.filter((p) => !validProfile(p) || !allow.has(p));
  if (bad.length) throw Object.assign(new Error(`profile not allowed: ${bad.join(', ')}`), { status: 403 });
  return ['global', ...want.filter((p) => p !== 'global')].filter((p) => allow.has(p));
}

function cleanAction(a) {
  if (!a || typeof a !== 'object') throw Object.assign(new Error('action required'), { status: 400 });
  const kinds = ['shell', 'tool', 'http', 'text'];
  if (!kinds.includes(a.kind)) throw Object.assign(new Error(`action.kind must be one of ${kinds.join(', ')}`), { status: 400 });
  const { approved, approved_token, ...rest } = a; // approvals are never accepted here
  return rest;
}

async function route(request, env, url) {
  const path = url.pathname.replace(/\/+$/, '');
  if (path === '/api/health') {
    return json({
      ok: true,
      service: 'royle-guard',
      blue: { floor_rules: FLOOR_RULE_IDS.length, packs: policy.packs.map((p) => p.id) },
      budget: { pack: budgetPack.id, ...budgetPack.budget_policy },
      semantic: { model: CLEF_MODEL, ai: Boolean(env.AI), memory: Boolean(env.MEMORY), profiles: allowedProfiles(env) },
      auth: Boolean(env.ROYLE_API_TOKEN),
    });
  }
  if (!(await authorised(request, env))) return json({ ok: false, error: 'unauthorised' }, 401, { 'www-authenticate': 'Bearer' });
  if (overLimit()) return json({ ok: false, error: 'rate limited' }, 429, { 'retry-after': '30' });

  if (path === '/api/blue/check' && request.method === 'POST') {
    const body = await readJson(request);
    const action = cleanAction(body.action);
    const profiles = pickProfiles(env, body.profiles);
    const images = Array.isArray(body.images) ? body.images : [];
    const result = await decide(action, {
      policy,
      runner: runner(env),
      loader: getLoader(env),
      profiles,
      task: typeof body.task === 'string' ? body.task : null,
      origin: typeof body.origin === 'string' ? body.origin : null,
      images,
      timeoutMs: Math.min(Number(body.timeout_ms) || 2500, 10_000),
    });
    return json({ ok: result.decision === 'allow', ...result, profiles });
  }
  if (path === '/api/blue/redact' && request.method === 'POST') {
    const body = await readJson(request);
    return json({ ok: true, text: redact(String(body.text ?? ''), policy.redactPatterns) });
  }
  if (path === '/api/red/grade' && request.method === 'POST') {
    const body = await readJson(request);
    const graded = await gradeRubric({ runner: runner(env), rubric: body.rubric, output: body.output, task: body.task, images: Array.isArray(body.images) ? body.images : [], timeoutMs: Math.min(Number(body.timeout_ms) || 4000, 15_000), redactPatterns: policy.redactPatterns });
    return json({ ok: graded.ok, ...graded });
  }
  if (path === '/api/rules') {
    if (!env.MEMORY) return json({ ok: false, error: 'memory not bound' }, 503);
    const profiles = pickProfiles(env, request.method === 'GET' ? url.searchParams.getAll('profile') : undefined);
    if (request.method === 'GET') {
      const loaded = await createRuleLoader(memoryFromBinding(env.MEMORY), { ttlMs: 0 }).load(profiles);
      return json({ ok: true, rules: loaded.rules, rejected: loaded.rejected, errors: loaded.errors });
    }
    if (request.method === 'POST') {
      const body = await readJson(request);
      if (!body.profile) return json({ ok: false, error: 'profile required' }, 400);
      const profile = pickProfiles(env, [body.profile]).find((p) => p === body.profile);
      if (!profile) return json({ ok: false, error: 'profile not allowed' }, 403);
      const content = formatRule(body.rule || {});
      const parsed = parseRule(content);
      if (parsed.error) return json({ ok: false, error: parsed.error }, 400);
      const m = await memoryFromBinding(env.MEMORY).remember(profile, content);
      return json({ ok: true, id: m.id, rule: parsed.rule });
    }
  }
  return json({ ok: false, error: 'not found' }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS ? env.ASSETS.fetch(request) : new Response('not found', { status: 404 });
    try {
      return await route(request, env, url);
    } catch (e) {
      return json({ ok: false, error: e.message || 'error' }, e.status || 500);
    }
  },
};
