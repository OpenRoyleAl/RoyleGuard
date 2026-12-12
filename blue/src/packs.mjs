// Policy packs: plain JSON, validated on load, composable.
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MATCH_FIELDS, rx } from './match.mjs';
import { mergeLimits } from './budget.mjs';
import { floorRules, parseProtect } from './floor.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_PACK_PATH = resolve(HERE, '..', 'packs', 'default.json');

const EFFECTS = new Set(['gate', 'deny']);
const SCOPE_RE = /^[a-z0-9][a-z0-9-]*$/;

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
  return pack;
}

export function loadPackFile(path) {
  const abs = resolve(path);
  if (!existsSync(abs)) throw new Error(`pack not found: ${path}`);
  let pack;
  try {
    pack = JSON.parse(readFileSync(abs, 'utf8'));
  } catch (e) {
    throw new Error(`pack ${path}: invalid JSON (${e.message})`);
  }
  validatePack(pack, path);
  pack.__path = abs;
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

/**
 * Resolve the pack list: the public default first, then --pack files, then ROYLE_BLUE_PACKS
 * (colon separated). Pass noDefault to skip the default pack.
 */
export function loadPolicy({ packPaths = [], noDefault = false, noFloor = false, env = process.env } = {}) {
  const paths = [];
  if (!noDefault) paths.push(DEFAULT_PACK_PATH);
  paths.push(...packPaths);
  if (env.ROYLE_BLUE_PACKS) paths.push(...env.ROYLE_BLUE_PACKS.split(':').filter(Boolean));
  const uniq = [...new Set(paths.map((p) => resolve(p)))];
  return compose(uniq.map(loadPackFile), { protect: parseProtect(env), floor: !noFloor });
}
