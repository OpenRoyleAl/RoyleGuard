// Pack validation and composition. Pure: no fs, no network, safe to bundle into a Worker.
import { MATCH_FIELDS, rx } from './match.mjs';
import { mergeLimits } from './budget.mjs';
import { floorRules } from './floor.mjs';

const EFFECTS = new Set(['gate', 'deny']);
const SCOPE_RE = /^[a-z0-9][a-z0-9-]*$/;
const WATCH_TYPES = new Set(['command', 'http', 'tcp-banner', 'process']);

function validateAction(a, where) {
  if (a === undefined || a === null) return;
  if (typeof a === 'string') return;
  if (typeof a !== 'object') throw new Error(`${where}: action must be a string, an array or an object`);
  if (a.command !== undefined && !Array.isArray(a.command)) throw new Error(`${where}: action.command must be an array`);
  if (!a.command && !a.shell) throw new Error(`${where}: action needs command or shell`);
}

/** Validate the private runtime-supervision block. Pure, so a Worker can load packs too. */
export function validateWatch(w, source = 'watch') {
  if (!w || typeof w !== 'object') throw new Error(`${source}: watch must be an object`);
  const ids = new Set();
  for (const g of w.groups || []) {
    if (!g.id || typeof g.id !== 'string') throw new Error(`${source}: watch group without id`);
    if (ids.has(g.id)) throw new Error(`${source}: duplicate watch group id "${g.id}"`);
    ids.add(g.id);
    if (g.every !== undefined && (!Number.isFinite(g.every) || g.every < 1))
      throw new Error(`${source}/${g.id}: every must be a positive number of seconds`);
    const cids = new Set();
    for (const c of g.checks || []) {
      const where = `${source}/${g.id}/${c.id || '?'}`;
      if (!c.id || typeof c.id !== 'string') throw new Error(`${source}/${g.id}: check without id`);
      if (cids.has(c.id)) throw new Error(`${where}: duplicate check id`);
      cids.add(c.id);
      if (!WATCH_TYPES.has(c.type)) throw new Error(`${where}: type must be one of ${[...WATCH_TYPES].join(', ')}`);
      if (c.type === 'command' && !c.command && !c.shell) throw new Error(`${where}: command check needs command or shell`);
      if (c.type === 'http' && !c.url) throw new Error(`${where}: http check needs url`);
      if (c.type === 'tcp-banner' && !Number.isInteger(c.port)) throw new Error(`${where}: tcp-banner check needs port`);
      if (c.type === 'process' && !c.pattern) throw new Error(`${where}: process check needs pattern`);
      if (c.command !== undefined && !Array.isArray(c.command)) throw new Error(`${where}: command must be an array`);
      if (c.failures !== undefined && (!Number.isInteger(c.failures) || c.failures < 1))
        throw new Error(`${where}: failures must be a positive integer`);
      validateAction(c.action, `${where}.action`);
    }
  }
  return w;
}

function validateSpec(spec, where) {
  if (!spec || typeof spec !== 'object') throw new Error(`${where}: match must be an object`);
  const keys = Object.keys(spec).filter((k) => k !== 'flags');
  if (!keys.length) throw new Error(`${where}: match needs at least one condition`);
  for (const k of keys) {
    if (!MATCH_FIELDS.includes(k)) throw new Error(`${where}: unknown match field "${k}"`);
    const v = spec[k];
    if (k === 'args') {
      if (!v || typeof v !== 'object') throw new Error(`${where}: args must be an object of regexes`);
      for (const src of Object.values(v)) rx(src, spec.flags || 'i');
    } else {
      if (!Array.isArray(v) || !v.length) throw new Error(`${where}: ${k} must be a non-empty array`);
      if (k !== 'kind') for (const src of v) rx(src, spec.flags || 'i'); // throws on bad regex
    }
  }
}

export function validatePack(pack, source = 'pack') {
  if (!pack || typeof pack !== 'object') throw new Error(`${source}: pack must be an object`);
  if (!pack.id || typeof pack.id !== 'string') throw new Error(`${source}: missing id`);
  const seen = new Set();
  for (const r of pack.rules || []) {
    const where = `${pack.id}/${r.id || '?'}`;
    if (!r.id || typeof r.id !== 'string') throw new Error(`${pack.id}: rule without id`);
    if (seen.has(r.id)) throw new Error(`${where}: duplicate rule id`);
    seen.add(r.id);
    if (!EFFECTS.has(r.effect)) throw new Error(`${where}: effect must be gate or deny`);
    if (r.effect === 'gate' && !SCOPE_RE.test(r.scope || '')) throw new Error(`${where}: gate rules need a scope (a-z0-9-)`);
    validateSpec(r.match, `${where}.match`);
    if (r.unless) validateSpec(r.unless, `${where}.unless`);
  }
  for (const p of pack.redact?.patterns || []) {
    if (!p.id || !p.regex) throw new Error(`${pack.id}: redact pattern needs id and regex`);
    new RegExp(p.regex, p.flags || 'g');
  }
  if (pack.watch) validateWatch(pack.watch, `${pack.id}.watch`);
  return pack;
}

/** Compose packs into one policy. Deny beats gate; budgets take the strictest limit. */
export function compose(packs, { protect = [], floor = true } = {}) {
  // The safety floor is always first and cannot be removed, replaced or approved away.
  // floor:false exists only so Red can build an "empty policy" to prove its scenarios have teeth.
  const rules = floor ? floorRules(protect) : [];
  const redactPatterns = [];
  const tests = [];
  const hygiene = [];
  let requireToken = false;
  const ids = new Set();
  for (const p of packs) {
    if (ids.has(p.id)) throw new Error(`pack "${p.id}" loaded twice`);
    ids.add(p.id);
    for (const r of p.rules || []) rules.push({ ...r, pack: p.id });
    redactPatterns.push(...(p.redact?.patterns || []));
    for (const t of p.tests || []) tests.push({ ...t, pack: p.id });
    hygiene.push(...(p.hygiene?.deny_patterns || []));
    if (p.approval?.require_token) requireToken = true;
  }
  return {
    rawPacks: packs,
    packs: [...(floor ? [{ id: 'royle-floor', version: 'built-in' }] : []), ...packs.map((p) => ({ id: p.id, version: p.version }))],
    rules,
    redactPatterns,
    tests,
    hygiene,
    limits: mergeLimits(packs.map((p) => p.budgets)),
    requireToken,
  };
}

