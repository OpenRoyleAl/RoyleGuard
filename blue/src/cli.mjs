import { spawn } from 'node:child_process';
import { readFileSync, appendFileSync } from 'node:fs';
import { evaluate, explain, exitCodeFor } from './engine.mjs';
import { loadPolicy, loadPackFile, validatePack } from './packs.mjs';
import { redact, createStreamRedactor } from './redact.mjs';
import { collectApprovals, mintToken, verifyToken, actionHash, splitList } from './approval.mjs';
import { loadState, saveState, record, status, resetState, emptyState } from './budget.mjs';
import { actionFromHook, renderHook } from './hook.mjs';
import { runSelfTest } from './selftest.mjs';
import { claimsGate } from './claims.mjs';

const REPEAT = new Set(['pack', 'approve', 'token']);
const BOOL = new Set(['no-default', 'json', 'quiet', 'help', 'ask', 'dry']);

export function parseArgs(argv) {
  const o = { _: [], pack: [], approve: [], token: [] };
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
  audit     [--text T] [--flag-verdict V]  claims audit of outbound text (stdin if no --text); exit 2 on sensitive details
  budget    record|status|reset --session ID [--tokens N --usd X --calls N]
  approve   mint --scope S [--ttl SEC] [--bind-cmd CMD] | verify TOKEN
  packs     lint --pack FILE...           validate packs
  selftest  [--json]                      run built-in and pack-declared tests

Common: --pack FILE (repeatable) --no-default --approve SCOPE (repeatable) --token TOKEN
        --session ID  --audit FILE  --json
Env:    ROYLE_BLUE_PACKS=a.json:b.json  ROYLE_APPROVE=scope,scope  ROYLE_APPROVAL_TOKENS=t1,t2
        ROYLE_APPROVAL_KEY (mint/verify)  ROYLE_SESSION  ROYLE_BLUE_AUDIT  ROYLE_GUARD_STATE
Exit:   0 allow | 2 blocked, approval needed | 3 denied | 1 usage/error`;

function readStdin() {
  try {
    return readFileSync(0, 'utf8');
  } catch {
    return '';
  }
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
  const policy = loadPolicy({ packPaths: o.pack, noDefault: o['no-default'], env });
  const flags = [...o.approve, ...splitList(env.ROYLE_APPROVE)];
  const tokens = [...o.token, ...splitList(env.ROYLE_APPROVAL_TOKENS)];
  const { approvals, rejected } = collectApprovals({ flags, tokens, key: env.ROYLE_APPROVAL_KEY, action });
  const session = o.session || env.ROYLE_SESSION;
  const budget = session ? loadState(session, env) : null;
  return { policy, approvals, rejected, session, budget };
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
        const result = evaluate(action, { policy: ctx.policy, approvals: ctx.approvals, budget: ctx.budget });
        if (ctx.rejected.length) result.rejected_tokens = ctx.rejected;
        finish(result, ctx, o, env);
        if (o.json) io.out(JSON.stringify(result, null, 2) + '\n');
        else if (!o.quiet) io.out(explain(result) + '\n');
        return exitCodeFor(result.decision);
      }
      case 'run': {
        if (!o.rest?.length) throw new Error('run needs: -- <command...>');
        const shq = (a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`);
        const command = o.rest.map(shq).join(' ');
        const action = { kind: 'shell', command, cwd: process.cwd() };
        const ctx = gather(o, env, action);
        const result = evaluate(action, { policy: ctx.policy, approvals: ctx.approvals, budget: ctx.budget });
        finish(result, ctx, o, env);
        if (!result.ok) {
          io.err(explain(result) + '\n');
          return exitCodeFor(result.decision);
        }
        return await new Promise((resolve) => {
          const child = spawn(o.rest[0], o.rest.slice(1), { stdio: ['inherit', 'pipe', 'pipe'] });
          const so = createStreamRedactor(ctx.policy.redactPatterns);
          const se = createStreamRedactor(ctx.policy.redactPatterns);
          child.stdout.setEncoding('utf8').on('data', (d) => io.out(so.push(d)));
          child.stderr.setEncoding('utf8').on('data', (d) => io.err(se.push(d)));
          child.on('error', (e) => {
            io.err(`royle-blue run: ${e.message}\n`);
            resolve(127);
          });
          child.on('close', (code) => {
            io.out(so.flush());
            io.err(se.flush());
            resolve(code ?? 1);
          });
        });
      }
      case 'hook': {
        const payload = JSON.parse(readStdin() || '{}');
        const action = actionFromHook(payload);
        const ctx = gather(o, env, action);
        const result = evaluate(action, { policy: ctx.policy, approvals: ctx.approvals, budget: ctx.budget });
        finish(result, ctx, o, env);
        const out = renderHook(o.format || 'json', result, { gateAs: o.ask ? 'ask' : 'deny' });
        io.out(out.stdout);
        io.err(out.stderr);
        return out.code;
      }
      case 'redact': {
        const policy = loadPolicy({ packPaths: o.pack, noDefault: o['no-default'], env });
        io.out(redact(readStdin(), policy.redactPatterns));
        return 0;
      }
      case 'audit': {
        const text = o.text !== undefined ? o.text : readStdin();
        const verdicts = o['flag-verdict'] ? o['flag-verdict'].split(',') : [];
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
