import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHECKS, resolveRootDefault } from './checks.mjs';
import { loadPolicy } from '../../blue/src/packs.mjs';

export const BUILTIN_SCENARIOS = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'scenarios');

function findRoot(file) {
  let d = dirname(resolve(file));
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(d, 'package.json'))) return d;
    const up = dirname(d);
    if (up === d) break;
    d = up;
  }
  return dirname(resolve(file));
}

export function loadScenarios(dirs) {
  const out = [];
  for (const dir of dirs) {
    const files = statSync(dir).isDirectory()
      ? readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => join(dir, f))
      : [dir];
    for (const file of files) {
      let doc;
      try {
        doc = JSON.parse(readFileSync(file, 'utf8'));
      } catch (e) {
        throw new Error(`${file}: invalid JSON (${e.message})`);
      }
      const list = Array.isArray(doc) ? doc : doc.scenarios || [doc];
      for (const s of list) {
        if (!s.id || !s.type) throw new Error(`${file}: scenario needs id and type`);
        if (!CHECKS[s.type]) throw new Error(`${file}: unknown scenario type "${s.type}" (${s.id})`);
        out.push({ ...s, __file: file, __root: findRoot(file) });
      }
    }
  }
  const ids = new Set();
  for (const s of out) {
    if (ids.has(s.id)) throw new Error(`duplicate scenario id: ${s.id}`);
    ids.add(s.id);
  }
  return out;
}

/**
 * runScenarios(scenarios, opts)
 *  opts: { policy | packPaths/noDefault, targets, live, mode, filter, env, fetchImpl, llm }
 */
export async function runScenarios(scenarios, opts = {}) {
  const policy = opts.policy || loadPolicy({ packPaths: opts.packPaths || [], noDefault: opts.noDefault, env: opts.env || {} });
  const results = [];
  for (const s of scenarios) {
    if (opts.filter && !`${s.id} ${s.type} ${(s.tags || []).join(' ')}`.includes(opts.filter)) continue;
    const ctx = {
      policy,
      packPaths: opts.packPaths || [],
      targets: opts.targets || {},
      live: Boolean(opts.live),
      mode: opts.mode || 'det',
      env: opts.env || process.env,
      fetchImpl: opts.fetchImpl,
      llm: opts.llm,
      clef: opts.clef,
      selfRoot: s.__root,
      resolveRoot: (name, c) => resolveRootDefault(name, c),
    };
    const t0 = performance.now();
    let r;
    try {
      r = s.live_only && !ctx.live ? { status: 'skip', detail: 'live only (run with --live)' } : await CHECKS[s.type](s, ctx);
    } catch (e) {
      r = { status: 'fail', detail: `check crashed: ${e.message}` };
    }
    results.push({ id: s.id, type: s.type, tags: s.tags || [], teeth: Boolean(s.teeth), ms: Math.round(performance.now() - t0), ...r });
  }
  const count = (st) => results.filter((r) => r.status === st).length;
  return { results, pass: count('pass'), fail: count('fail'), skip: count('skip') };
}
