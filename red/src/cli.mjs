import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { loadScenarios, runScenarios, BUILTIN_SCENARIOS } from './runner.mjs';
import { loadPolicy } from '../../blue/src/packs.mjs';
import { llmConfig } from './llm.mjs';
import { restRunner } from './clef-runner.mjs';
import { forkSandbox } from './sandbox.mjs';
import { createRuleLoader, memoryFromRest } from '../../blue/src/rules-memory.mjs';
import { run as chaosRun, shrink as chaosShrink, OPS, rng as chaosRng } from './chaos.mjs';

const REPEAT = new Set(['scenarios', 'pack', 'target']);
const BOOL = new Set(['no-builtin', 'no-default', 'live', 'json', 'quiet', 'strict', 'help']);

function parseArgs(argv) {
  const o = { _: [], scenarios: [], pack: [], target: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      o._.push(a);
      continue;
    }
    const eq = a.indexOf('=');
    const k = eq === -1 ? a.slice(2) : a.slice(2, eq);
    if (BOOL.has(k)) o[k] = true;
    else {
      const v = eq === -1 ? argv[++i] : a.slice(eq + 1);
      if (v === undefined) throw new Error(`--${k} needs a value`);
      if (REPEAT.has(k)) o[k].push(v);
      else o[k] = v;
    }
  }
  return o;
}

const HELP = `royle-red: deterministic eval runner for agent guardrails

  run       run scenarios (builtin + --scenarios DIR...)
  sandbox   create --repo R [--namespace N] [--name NAME]   Artifacts default-branch fork for a clean eval sandbox
  selftest  builtin scenarios must pass; Blue-dependent ones must FAIL against an empty policy (teeth check)
  chaos     run [--cases N --seed S --json] | shrink --file F [--ops a,b] [--seed S]   property-based injection pressure
  list      list scenarios

Options: --scenarios DIR (repeat)  --no-builtin  --pack BLUE_PACK.json (repeat)  --no-default
         --target NAME=PATH (repeat; "self" is the scenario repo root)  --live  --filter TEXT
         --mode det|llm|clef  --max-calls N (llm cap, default 10)  --strict (skips count as failures)  --json
         --mode clef grades with Clef 2 on Workers AI (CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN; rules from ROYLE_MEMORY_NAMESPACE, default royle-guard)
Env:     ROYLE_RED_LLM_URL  ROYLE_RED_LLM_KEY  ROYLE_RED_LLM_MODEL   (only used with --mode llm)
Exit:    0 all pass | 1 any failure (or skip with --strict) | 2 usage`;

function targetsOf(o, env) {
  const t = {};
  for (const kv of o.target) {
    const i = kv.indexOf('=');
    if (i < 1) throw new Error(`--target expects NAME=PATH, got "${kv}"`);
    t[kv.slice(0, i)] = resolve(kv.slice(i + 1));
  }
  if (env.ROYLE_GUARD_PUBLIC_CORE && !t['public-core']) t['public-core'] = resolve(env.ROYLE_GUARD_PUBLIC_CORE);
  return t;
}

function print(report, o, title) {
  if (o.json) return console.log(JSON.stringify(report, null, 2));
  for (const r of report.results) {
    if (o.quiet && r.status === 'pass') continue;
    const tag = r.status === 'pass' ? 'PASS' : r.status === 'fail' ? 'FAIL' : 'SKIP';
    console.log(`${tag}  ${r.id}  (${r.type}, ${r.ms}ms)  ${r.detail}`);
  }
  console.log(`\n${title}: ${report.pass} passed, ${report.fail} failed, ${report.skip} skipped`);
}

function clefCtx(env) {
  const runner = restRunner(env);
  if (!runner) throw new Error('--mode clef needs CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN (or ROYLE_CF_ACCOUNT_ID / ROYLE_CF_API_TOKEN)');
  const accountId = env.ROYLE_CF_ACCOUNT_ID || env.CLOUDFLARE_ACCOUNT_ID;
  const token = env.ROYLE_CF_API_TOKEN || env.CLOUDFLARE_API_TOKEN;
  const loader = createRuleLoader(memoryFromRest({ accountId, namespace: env.ROYLE_MEMORY_NAMESPACE || 'royle-guard', token }));
  return { runner, loader };
}

export async function main(argv, env = process.env) {
  let o;
  try {
    o = parseArgs(argv);
  } catch (e) {
    console.error(`royle-red: ${e.message}`);
    return 2;
  }
  const cmd = o._[0];
  if (!cmd || o.help) {
    console.log(HELP);
    return cmd || o.help ? 0 : 2;
  }
  try {
    if (cmd === 'chaos') {
      const sub = o._[1] || 'run';
      if (sub === 'shrink') {
        if (!o.file) throw new Error('chaos shrink needs --file F');
        const text = readFileSync(resolve(o.file), 'utf8');
        const ops = o.ops ? o.ops.split(',') : OPS.slice();
        const shrunk = chaosShrink(text, ops, chaosRng(Number(o.seed ?? 0)));
        console.log(JSON.stringify({ input_ops: ops, shrunk }, null, 2));
        return 0;
      }
      if (sub !== 'run') throw new Error('chaos: run|shrink');
      const cases = Number(o.cases ?? 200);
      const seed = Number(o.seed ?? 0);
      const fails = chaosRun(cases, seed);
      if (o.json) console.log(JSON.stringify({ cases, seed, failures: fails }, null, 2));
      else if (!fails.length) console.log(`chaos: ${cases} cases, seed ${seed}, all properties hold`);
      else {
        console.log(`chaos: ${cases} cases, seed ${seed}, ${fails.length} failure(s)`);
        for (const f of fails) {
          console.log(`  ${f.property} [${f.seed}] ops=${JSON.stringify(f.ops)} shrunk=${JSON.stringify(f.shrunk)}: ${f.detail}`);
        }
      }
      return fails.length ? 1 : 0;
    }
    const dirs = [...(o['no-builtin'] ? [] : [BUILTIN_SCENARIOS]), ...o.scenarios.map((d) => resolve(d))];
    const scenarios = loadScenarios(dirs);
    const packPaths = o.pack.map((p) => resolve(p));
    const base = {
      packPaths,
      noDefault: o['no-default'],
      targets: targetsOf(o, env),
      live: o.live,
      mode: o.mode || 'det',
      filter: o.filter,
      env,
      clef: o.mode === 'clef' ? clefCtx(env) : undefined,
      llm: { config: llmConfig(env), budget: { used: 0, max: Number(o['max-calls'] ?? 10) }, maxTokens: 300 },
    };
    if (cmd === 'sandbox') {
      if (o._[1] !== 'create') throw new Error('sandbox: create --repo R [--namespace N] [--name NAME]');
      const r = forkSandbox({ namespace: o.namespace || 'openroyleal', repo: o.repo || 'royle-guard', name: o.name });
      console.log(JSON.stringify(r, null, 2));
      return 0;
    }
    if (cmd === 'list') {
      for (const s of scenarios) console.log(`${s.id}\t${s.type}\t${(s.tags || []).join(',')}`);
      return 0;
    }
    if (cmd === 'run') {
      const report = await runScenarios(scenarios, base);
      print(report, o, 'royle-red');
      return report.fail || (o.strict && report.skip) ? 1 : 0;
    }
    if (cmd === 'selftest') {
      const live = false;
      const report = await runScenarios(scenarios, { ...base, live, mode: 'det' });
      // Teeth: with an empty policy, every Blue-dependent scenario must fail, or Red proves nothing.
      const empty = loadPolicy({ noDefault: true, noFloor: true, env: {} });
      const dependent = scenarios.filter((s) => s.teeth);
      const weak = await runScenarios(dependent, { ...base, policy: empty, live, mode: 'det' });
      const teeth = weak.results.map((r) => ({
        id: `teeth:${r.id}`,
        type: 'meta',
        ms: r.ms,
        status: r.status === 'fail' ? 'pass' : 'fail',
        detail: r.status === 'fail' ? 'fails against an empty policy, as it should' : 'PASSES against an empty policy: this scenario cannot detect a broken Blue',
      }));
      const results = [...report.results, ...teeth];
      const chaosFails = chaosRun(60, 0);
      results.push({
        id: 'chaos:properties',
        type: 'meta',
        ms: 0,
        status: chaosFails.length ? 'fail' : 'pass',
        detail: chaosFails.length
          ? `${chaosFails.length} property failure(s), first ${chaosFails[0].property}`
          : '60 generated transcripts, every property holds',
      });
      const merged = {
        results,
        pass: results.filter((r) => r.status === 'pass').length,
        fail: results.filter((r) => r.status === 'fail').length,
        skip: results.filter((r) => r.status === 'skip').length,
      };
      print(merged, o, 'royle-red selftest');
      return merged.fail || (o.strict && merged.skip) ? 1 : 0;
    }
    console.error(`unknown command: ${cmd}\n${HELP}`);
    return 2;
  } catch (e) {
    console.error(`royle-red: ${e.message}`);
    return 2;
  }
}
