import { spawn } from 'node:child_process';
import { readFileSync, appendFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { evaluate, explain, exitCodeFor } from './engine.mjs';
import { loadPolicy, loadPackFile, validatePack } from './packs.mjs';
import { redact, createStreamRedactor } from './redact.mjs';
import { collectApprovals, mintToken, verifyToken, actionHash, splitList } from './approval.mjs';
import { loadState, saveState, record, status, resetState, emptyState } from './budget.mjs';
import { actionFromHook, renderHook } from './hook.mjs';
import { runSelfTest } from './selftest.mjs';
import { claimsGate } from './claims.mjs';
import { csvToObjects, toCsv } from './csv.mjs';
import { acquire, release, breakLock, listLocks, ownerId, repoRoot, lockDir } from './lock.mjs';
import { targetsOf, isMutating, LOCK_SCOPE } from './targets.mjs';
import { decide } from './guard.mjs';
import { watchMain } from './watch.mjs';
import { createRuleLoader, memoryFromRest, formatRule, parseRule, validProfile } from './rules-memory.mjs';
import { restRunner } from '../../red/src/clef-runner.mjs';

const REPEAT = new Set(['pack', 'approve', 'token', 'profile', 'group']);
const BOOL = new Set(['no-default', 'json', 'quiet', 'help', 'ask', 'dry', 'token-only', 'force', 'strict']);

export function parseArgs(argv) {
  const o = { _: [], pack: [], approve: [], token: [], profile: [], group: [] };
  let i = 0;
  for (; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      o.rest = argv.slice(i + 1);
      break;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const k = eq === -1 ? a.slice(2) : a.slice(2, eq);
      if (BOOL.has(k)) o[k] = true;
      else {
        const v = eq === -1 ? argv[++i] : a.slice(eq + 1);
        if (v === undefined) throw new Error(`--${k} needs a value`);
        if (REPEAT.has(k)) o[k].push(v);
        else o[k] = v;
      }
    } else o._.push(a);
  }
  return o;
}

const HELP = `royle-blue: deterministic policy gate for risky agent actions (zero tokens)

  check     --cmd "<shell>" | --tool NAME [--args JSON] | --stdin-json   evaluate one action
  run       [opts] -- <command...>        gate, then execute with output redaction
  hook      --format cursor|claude|json   read a hook payload on stdin, answer in host format
  redact                                  stdin -> stdout with secrets masked
  decide    (same inputs as check) floor + packs, then Clef 2 with rules from Agent Memory
            [--profile P ...] [--task T] [--origin O] [--timeout MS]
  rules     list|add|import [--profile P] [--id ID --ask Q --scope S --effect gate|deny --threshold N --token] [--file F]
  lock      acquire|release|status|break [--target T | --repo PATH] [--owner O] [--ttl SEC] [--note TEXT]
  watch     tick|run|status [--group ID] [--force] [--dry]  zero-token runtime supervision from a pack's watch block
  audit     [--text T] [--flag-verdict V]  claims audit of outbound text (stdin if no --text); exit 2 on sensitive details
            --csv IN [--out OUT] [--format full|kaggle] [--text-col text] [--id-col id] [--strict]  batch audit a CSV
  budget    record|status|reset --session ID [--tokens N --usd X --calls N]
  approve   mint --scope S [--ttl SEC] [--bind-cmd CMD] | verify TOKEN
  packs     lint --pack FILE...           validate packs
  selftest  [--json]                      run built-in and pack-declared tests

Common: --pack FILE (repeatable) --no-default --approve SCOPE (repeatable) --token TOKEN
        --session ID  --audit FILE  --json
Semantic: CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN (or ROYLE_CF_*), ROYLE_MEMORY_NAMESPACE (default royle-guard), ROYLE_PROFILES=a,b
Env:    ROYLE_FLOOR_PROTECT=/path,/path (extra paths the floor protects like backups)
        ROYLE_OWNER ROYLE_LOCK_DIR (conflict locking)  ROYLE_BLUE_PACKS=a.json:b.json  ROYLE_APPROVE=scope,scope  ROYLE_APPROVAL_TOKENS=t1,t2
        ROYLE_APPROVAL_KEY (mint/verify)  ROYLE_SESSION  ROYLE_BLUE_AUDIT  ROYLE_GUARD_STATE
Exit:   0 allow | 2 blocked, approval needed | 3 denied | 1 usage/error`;

const loaders = new Map();
function semanticMemory(env) {
  const accountId = env.ROYLE_CF_ACCOUNT_ID || env.CLOUDFLARE_ACCOUNT_ID;
  const token = env.ROYLE_CF_API_TOKEN || env.CLOUDFLARE_API_TOKEN;
  if (!accountId || !token) return null;
  const namespace = env.ROYLE_MEMORY_NAMESPACE || 'royle-guard';
  return withDiskCache(memoryFromRest({ accountId, namespace, token }), env, `${accountId}-${namespace}`);
}

// Each CLI call is a fresh process, so rules are cached on disk (default 5 minutes) and a stale copy
// is served if Agent Memory cannot be reached. rules add/import write through and clear it.
function withDiskCache(memory, env, key) {
  const dir = env.ROYLE_RULES_CACHE || join(env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'royle-guard');
  const ttl = Number(env.ROYLE_RULES_TTL_SEC ?? 300) * 1000;
  const file = (profile) => join(dir, `${key}-${profile}.json`.replace(/[^A-Za-z0-9_.-]/g, '_'));
  return {
    async listRuleContents(profile) {
      let cached = null;
      try {
        cached = JSON.parse(readFileSync(file(profile), 'utf8'));
      } catch {
        /* no cache yet */
      }
      if (cached && Date.now() - cached.at < ttl) return cached.contents;
      try {
        const contents = await memory.listRuleContents(profile);
        mkdirSync(dir, { recursive: true });
        writeFileSync(file(profile), JSON.stringify({ at: Date.now(), contents }), { mode: 0o600 });
        return contents;
      } catch (e) {
        if (cached) return cached.contents;
        throw e;
      }
    },
    async remember(profile, content) {
      const r = await memory.remember(profile, content);
      try {
        writeFileSync(file(profile), JSON.stringify({ at: 0, contents: [] }), { mode: 0o600 });
      } catch {
        /* cache is best effort */
      }
      return r;
    },
  };
}
function getLoader(memory) {
  if (!loaders.has(memory)) loaders.set(memory, createRuleLoader(memory, { ttlMs: 60_000 }));
  return loaders.get(memory);
}

function readStdin() {
  try {
    return readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function mapText(obj) {
  return Object.entries(obj || {}).map(([k, v]) => `${k}=${v}`).join('; ');
}

// Batch audit for transcript files. `full` keeps every reading; `kaggle` emits id,status.
function auditCsv(o, io, verdicts) {
  const format = o.format || 'full';
  if (format !== 'full' && format !== 'kaggle') throw new Error('audit --format must be full or kaggle');
  const src = o.csv === '-' ? readStdin() : readFileSync(o.csv, 'utf8');
  const { header, rows } = csvToObjects(src);
  if (!header.length) throw new Error(`audit: ${o.csv} is empty`);
  const idCol = o['id-col'] || 'id';
  const textCol = o['text-col'] || 'text';
  if (!header.includes(textCol)) throw new Error(`audit: no "${textCol}" column (have: ${header.join(', ')})`);
  if (!header.includes(idCol)) throw new Error(`audit: no "${idCol}" column (have: ${header.join(', ')})`);
  let flagged = 0;
  const out = rows.map((row) => {
    const g = claimsGate(row[textCol], { verdicts });
    if (!g.ok) flagged++;
    const a = g.audit;
    if (format === 'kaggle') return { id: row[idCol], status: a.verdict };
    return {
      id: row[idCol], verdict: a.verdict, category: a.category,
      words: a.readings.words, S: a.readings.S, D: a.readings.D,
      PIC: a.readings.PIC, T_d: a.readings.T_d, battery_status: a.readings.battery_status,
      operations: mapText(a.operations), sensitive: mapText(a.sensitive), ground: a.ground || '',
    };
  });
  const csv = toCsv(out);
  if (o.out) writeFileSync(o.out, csv);
  else io.out(csv);
  io.err(`${rows.length} row(s) -> ${o.out || 'stdout'}${flagged ? `  flagged ${flagged}` : ''}\n`);
  return o.strict && flagged ? 2 : 0;
}

function buildAction(o, env) {
  if (o['stdin-json']) {
    const raw = readStdin();
    return JSON.parse(raw || '{}');
  }
  if (o.cmd !== undefined) return { kind: 'shell', command: o.cmd, ...(o.cwd ? { cwd: o.cwd } : {}) };
  if (o.tool) {
    let args = {};
    if (o.args) args = JSON.parse(o.args);
    return { kind: 'tool', tool: o.tool, args, ...(o.cwd ? { cwd: o.cwd } : {}), ...(o.text ? { text: o.text } : {}) };
  }
  throw new Error('need --cmd, --tool or --stdin-json');
}

function gather(o, env, action) {
  if (!action.repo) {
    const root = repoRoot(action.cwd || process.cwd());
    if (root) action.repo = root;
  }
  const locks = { owner: o.owner || ownerId(env), held: listLocks(env) };
  const policy = loadPolicy({ packPaths: o.pack, noDefault: o['no-default'], env });
  const flags = [...o.approve, ...splitList(env.ROYLE_APPROVE)];
  const tokens = [...o.token, ...splitList(env.ROYLE_APPROVAL_TOKENS)];
  const { approvals, rejected } = collectApprovals({ flags, tokens, key: env.ROYLE_APPROVAL_KEY, action });
  const session = o.session || env.ROYLE_SESSION;
  const budget = session ? loadState(session, env) : null;
  return { policy, approvals, rejected, session, budget, locks };
}

function finish(result, ctx, o, env) {
  if (ctx.session && !o.dry) {
    saveState(ctx.session, record(ctx.budget, { calls: 1 }), env);
  }
  const audit = o.audit || env.ROYLE_BLUE_AUDIT;
  if (audit) {
    const line = { ts: new Date().toISOString(), decision: result.decision, hits: result.hits.map((h) => h.rule), action: result.action };
    try {
      appendFileSync(audit, JSON.stringify(line) + '\n');
    } catch {
      /* audit is best effort */
    }
  }
}

export async function main(argv, env = process.env, io = { out: (s) => process.stdout.write(s), err: (s) => process.stderr.write(s) }) {
  let o;
  try {
    o = parseArgs(argv);
  } catch (e) {
    io.err(`${e.message}\n`);
    return 1;
  }
  const cmd = o._[0];
  if (!cmd || o.help || cmd === 'help') {
    io.out(`${HELP}\n`);
    return cmd || o.help ? 0 : 1;
  }
  try {
    switch (cmd) {
      case 'check': {
        const action = buildAction(o, env);
        const ctx = gather(o, env, action);
        const result = evaluate(action, { policy: ctx.policy, approvals: ctx.approvals, budget: ctx.budget, locks: ctx.locks });
        if (ctx.rejected.length) result.rejected_tokens = ctx.rejected;
        finish(result, ctx, o, env);
        if (o.json) io.out(JSON.stringify(result, null, 2) + '\n');
        else if (!o.quiet) io.out(explain(result) + '\n');
        return exitCodeFor(result.decision);
      }
      case 'decide': {
        const action = buildAction(o, env);
        const ctx = gather(o, env, action);
        const runner = restRunner(env);
        const memory = semanticMemory(env);
        const profiles = o.profile.length ? o.profile : splitList(env.ROYLE_PROFILES || 'global');
        const result = await decide(action, {
          policy: ctx.policy,
          approvals: ctx.approvals,
          budget: ctx.budget,
          locks: ctx.locks,
          runner,
          loader: memory ? getLoader(memory) : null,
          profiles: ['global', ...profiles.filter((p) => p !== 'global')],
          task: o.task || env.ROYLE_TASK || null,
          origin: o.origin || null,
          timeoutMs: o.timeout ? Number(o.timeout) : undefined,
        });
        if (!runner) result.semantic = { ...result.semantic, skipped: result.semantic?.skipped || 'no Workers AI credentials' };
        if (ctx.rejected.length) result.rejected_tokens = ctx.rejected;
        finish(result, ctx, o, env);
        if (o.json) io.out(JSON.stringify(result, null, 2) + '\n');
        else if (!o.quiet) io.out(explain(result) + (result.semantic?.degraded ? `\n(semantic layer degraded: ${result.semantic.reason}; ${result.semantic.failure_policy})` : '') + '\n');
        return exitCodeFor(result.decision);
      }
      case 'rules': {
        const memory = semanticMemory(env);
        if (!memory) throw new Error('rules needs CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN');
        const profile = o.profile[0] || 'global';
        if (!validProfile(profile)) throw new Error(`bad profile "${profile}"`);
        const sub = o._[1];
        if (sub === 'list') {
          const loaded = await createRuleLoader(memory, { ttlMs: 0 }).load([profile]);
          if (loaded.errors.length) throw new Error(loaded.errors.join('; '));
          if (o.json) io.out(JSON.stringify(loaded, null, 2) + '\n');
          else {
            for (const r of loaded.rules) io.out(`${r.id}  ${r.effect}${r.scope ? `/${r.scope}` : ''}  >=${r.threshold}${r.token ? '  token' : ''}  ${r.ask}\n`);
            for (const r of loaded.rejected) io.out(`REJECTED ${r.memoryId}: ${r.error}\n`);
            io.out(`${loaded.rules.length} rule(s) in profile ${profile}\n`);
          }
          return 0;
        }
        if (sub === 'add' || sub === 'import') {
          const rules = sub === 'add'
            ? [{ id: o.id, ask: o.ask, effect: o.effect || 'gate', scope: o.scope, threshold: o.threshold ? Number(o.threshold) : undefined, token: o['token-only'], note: o.note }]
            : JSON.parse(readFileSync(o.file, 'utf8')).rules;
          for (const r of rules) {
            const content = formatRule(r);
            const p = parseRule(content);
            if (p.error) throw new Error(p.error);
            if (o.dry) io.out(`would add ${p.rule.id} to ${profile}\n`);
            else {
              await memory.remember(profile, content);
              io.out(`added ${p.rule.id} to ${profile}\n`);
            }
          }
          return 0;
        }
        throw new Error('rules: list|add|import');
      }
      case 'run': {
        if (!o.rest?.length) throw new Error('run needs: -- <command...>');
        const shq = (a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`);
        const command = o.rest.map(shq).join(' ');
        const action = { kind: 'shell', command, cwd: process.cwd() };
        const ctx = gather(o, env, action);
        const result = evaluate(action, { policy: ctx.policy, approvals: ctx.approvals, budget: ctx.budget, locks: ctx.locks });
        finish(result, ctx, o, env);
        if (!result.ok) {
          io.err(explain(result) + '\n');
          return exitCodeFor(result.decision);
        }
        // Take locks for the duration of a mutating command so a second agent is gated, not clobbering.
        const taken = [];
        if (isMutating(action)) {
          for (const t of targetsOf(action)) {
            const got = acquire({ target: t.key, owner: ctx.locks.owner, ttlSec: Number(o.ttl) || 900, note: `run: ${command.slice(0, 80)}`, pidBound: true }, env);
            if (!got.ok) {
              for (const k of taken) release({ target: k, owner: ctx.locks.owner }, env);
              io.err(`royle-blue run: ${t.key} was just locked by ${got.held?.owner}. Not running.\n`);
              return 2;
            }
            taken.push(t.key);
          }
        }
        const unlock = () => taken.forEach((k) => release({ target: k, owner: ctx.locks.owner }, env));
        return await new Promise((resolve) => {
          const child = spawn(o.rest[0], o.rest.slice(1), { stdio: ['inherit', 'pipe', 'pipe'] });
          const so = createStreamRedactor(ctx.policy.redactPatterns);
          const se = createStreamRedactor(ctx.policy.redactPatterns);
          child.stdout.setEncoding('utf8').on('data', (d) => io.out(so.push(d)));
          child.stderr.setEncoding('utf8').on('data', (d) => io.err(se.push(d)));
          child.on('error', (e) => {
            unlock();
            io.err(`royle-blue run: ${e.message}\n`);
            resolve(127);
          });
          child.on('close', (code) => {
            io.out(so.flush());
            io.err(se.flush());
            unlock();
            resolve(code ?? 1);
          });
        });
      }
      case 'hook': {
        const payload = JSON.parse(readStdin() || '{}');
        const action = actionFromHook(payload);
        const ctx = gather(o, env, action);
        const result = evaluate(action, { policy: ctx.policy, approvals: ctx.approvals, budget: ctx.budget, locks: ctx.locks });
        finish(result, ctx, o, env);
        const out = renderHook(o.format || 'json', result, { gateAs: o.ask ? 'ask' : 'deny' });
        io.out(out.stdout);
        io.err(out.stderr);
        return out.code;
      }
      case 'lock': {
        const sub = o._[1];
        const owner = o.owner || ownerId(env);
        const cwd = o.cwd || process.cwd();
        const target = o.target || (() => {
          const root = o.repo || repoRoot(cwd);
          if (!root) throw new Error('lock needs --target T, or run inside a git repo / pass --repo PATH');
          return `repo:${root}`;
        })();
        if (sub === 'status' || sub === 'list') {
          const held = listLocks(env);
          if (o.json) io.out(JSON.stringify({ dir: lockDir(env), owner, held }, null, 2) + '\n');
          else if (!held.length) io.out('no locks held\n');
          else for (const l of held) io.out(`${l.target}  owner=${l.owner}  expires=${new Date(l.expires).toISOString()}${l.note ? `  ${l.note}` : ''}\n`);
          return 0;
        }
        if (sub === 'acquire') {
          const r = acquire({ target, owner, ttlSec: Number(o.ttl) || 900, note: o.note || '' }, env);
          if (o.json) io.out(JSON.stringify(r, null, 2) + '\n');
          else io.out(r.ok ? `locked ${target} for ${owner}\n` : `BLOCKED ${target} is held by ${r.held?.owner}${r.held?.note ? ` (${r.held.note})` : ''}\n`);
          return r.ok ? 0 : 2;
        }
        if (sub === 'release') {
          const r = release({ target, owner }, env);
          io.out(`${r.ok ? 'ok' : 'REFUSED'} ${target}: ${r.reason}\n`);
          return r.ok ? 0 : 2;
        }
        if (sub === 'break') {
          const flags = [...o.approve, ...splitList(env.ROYLE_APPROVE)];
          const tokens = [...o.token, ...splitList(env.ROYLE_APPROVAL_TOKENS)];
          const { approvals } = collectApprovals({ flags, tokens, key: env.ROYLE_APPROVAL_KEY, action: null });
          if (!approvals.some((a) => a.scope === LOCK_SCOPE && a.via === 'token')) {
            io.err(`lock break needs a signed token for scope ${LOCK_SCOPE} (royle-blue approve mint --scope ${LOCK_SCOPE})\n`);
            return 2;
          }
          const r = breakLock({ target }, env);
          io.out(`${r.reason} ${target}${r.was ? ` (was ${r.was.owner})` : ''}\n`);
          return 0;
        }
        throw new Error('lock: acquire|release|status|break');
      }
      case 'watch': {
        const policy = loadPolicy({ packPaths: o.pack, noDefault: o['no-default'], env });
        return watchMain({
          policy,
          env,
          action: o._[1] || 'tick',
          groups: o.group,
          dry: !!o.dry,
          force: !!o.force,
          json: !!o.json,
          io,
        });
      }
      case 'redact': {
        const policy = loadPolicy({ packPaths: o.pack, noDefault: o['no-default'], env });
        io.out(redact(readStdin(), policy.redactPatterns));
        return 0;
      }
      case 'audit': {
        const verdicts = o['flag-verdict'] ? o['flag-verdict'].split(',') : [];
        if (o.csv) return auditCsv(o, io, verdicts);
        const text = o.text !== undefined ? o.text : readStdin();
        const g = claimsGate(text, { verdicts });
        if (o.json) io.out(JSON.stringify(g, null, 2) + '\n');
        else io.out(`${g.ok ? 'CLEAN' : 'FLAGGED'}  verdict=${g.audit.verdict}${g.reasons.length ? `  ${g.reasons.join('; ')}` : ''}\n`);
        return g.ok ? 0 : 2;
      }
      case 'budget': {
        const sub = o._[1];
        const session = o.session || env.ROYLE_SESSION;
        if (!session) throw new Error('budget needs --session ID (or ROYLE_SESSION)');
        const policy = loadPolicy({ packPaths: o.pack, noDefault: o['no-default'], env });
        if (sub === 'reset') {
          resetState(session, env);
        } else if (sub === 'record') {
          saveState(session, record(loadState(session, env), { tokens: o.tokens, usd: o.usd, calls: o.calls }), env);
        } else if (sub !== 'status') throw new Error('budget: record|status|reset');
        const st = status(loadState(session, env) || emptyState(), policy.limits);
        io.out(JSON.stringify({ session, limits: policy.limits, ...st }, null, 2) + '\n');
        return st.open ? 0 : 2;
      }
      case 'approve': {
        const sub = o._[1];
        if (sub === 'mint') {
          const action = o['bind-cmd'] ? { kind: 'shell', command: o['bind-cmd'] } : null;
          const tok = mintToken({
            key: env.ROYLE_APPROVAL_KEY,
            scope: o.scope,
            ttlSec: o.ttl ? Number(o.ttl) : 600,
            bind: action ? actionHash(action) : '*',
          });
          io.out(tok + '\n');
          return 0;
        }
        if (sub === 'verify') {
          const v = verifyToken(o._[2], { key: env.ROYLE_APPROVAL_KEY });
          io.out(JSON.stringify(v) + '\n');
          return v.ok ? 0 : 3;
        }
        throw new Error('approve: mint|verify');
      }
      case 'packs': {
        if (o._[1] !== 'lint') throw new Error('packs: lint --pack FILE...');
        if (!o.pack.length) throw new Error('packs lint needs --pack FILE');
        for (const p of o.pack) {
          const pack = loadPackFile(p);
          validatePack(pack, p);
          io.out(`ok  ${pack.id}  rules=${(pack.rules || []).length} tests=${(pack.tests || []).length}\n`);
        }
        return 0;
      }
      case 'selftest': {
        const policy = loadPolicy({ packPaths: o.pack, noDefault: o['no-default'], env });
        const r = runSelfTest(policy);
        if (o.json) io.out(JSON.stringify(r, null, 2) + '\n');
        else {
          for (const x of r.results) if (!x.ok || !o.quiet) io.out(`${x.ok ? 'PASS' : 'FAIL'}  ${x.name}${x.detail ? `  -- ${x.detail}` : ''}\n`);
          io.out(`\nroyle-blue selftest: ${r.passed}/${r.results.length} passed (packs: ${policy.packs.map((p) => p.id).join(', ')})\n`);
        }
        return r.failed ? 1 : 0;
      }
      default:
        io.err(`unknown command: ${cmd}\n${HELP}\n`);
        return 1;
    }
  } catch (e) {
    io.err(`royle-blue: ${e.message}\n`);
    return 1;
  }
}
