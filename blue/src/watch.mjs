// royle-blue watch: zero-token runtime supervision.
//
// The engine is generic and lives in the public repo: scheduling, consecutive-failure
// hysteresis, Blue gating for every action, cooldowns, notification with quiet hours,
// and state. Targets and domain checks come from a private pack (`watch.groups`), so
// ports, hosts, pane names and scripts never enter this repository.
//
// A check is one of:
//   command     run a command; its JSON stdout may carry issues and suggested actions
//   http        GET a URL and assert status (and optionally body/json)
//   tcp-banner  connect to host:port and assert a banner prefix
//   process     assert a process matches `pattern` (pgrep -f)
//
// A check command may print a JSON object, an array, or `{ "issues": [...] }`. Each issue
// is `{ id?, ok?, detail?, notify?, action?, cooldown?, critical?, vars? }`. Without JSON,
// the exit code decides and the check has one issue.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { evaluate, explain } from './engine.mjs';

export function expandHome(p, env = process.env) {
  if (typeof p !== 'string' || !p.startsWith('~')) return p;
  const home = env.HOME || homedir();
  return p === '~' ? home : join(home, p.slice(2));
}

export function loadWatchConfig(policy, env = process.env) {
  const cfg = {
    state_dir: '~/.local/state/royle-guard/watch',
    log: '~/logs/royle-guard-watch.log',
    quiet_hours: null,
    notify: null,
    default_timeout: 30,
    default_failures: 1,
    default_cooldown: 900,
    groups: [],
  };
  for (const p of policy.rawPacks || []) {
    const w = p.watch;
    if (!w) continue;
    for (const k of Object.keys(cfg)) {
      if (k !== 'groups' && w[k] !== undefined) cfg[k] = w[k];
    }
    for (const g of w.groups || []) cfg.groups.push({ ...g, pack: p.id });
  }
  cfg.state_dir = expandHome(cfg.state_dir, env);
  cfg.log = expandHome(cfg.log, env);
  return cfg;
}

const sha = (s) => createHash('sha256').update(s).digest('hex').slice(0, 16);

function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value));
}

function logLine(cfg, text) {
  mkdirSync(dirname(cfg.log), { recursive: true });
  appendFileSync(cfg.log, `${new Date().toISOString()} ${text}\n`);
}

export function inQuiet(cfg, date = new Date()) {
  const q = cfg.quiet_hours;
  if (!q) return false;
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', { timeZone: q.tz || 'UTC', hour: '2-digit', hour12: false }).format(date),
  );
  const start = Number(q.start);
  const end = Number(q.end);
  if (!Number.isFinite(hour) || !Number.isFinite(start) || !Number.isFinite(end)) return false;
  return start > end ? hour >= start || hour < end : hour >= start && hour < end;
}

function subst(value, vars) {
  if (typeof value === 'string') return value.replace(/\{([A-Za-z0-9_.-]+)\}/g, (m, k) => (vars[k] === undefined ? m : String(vars[k])));
  if (Array.isArray(value)) return value.map((v) => subst(v, vars));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = subst(v, vars);
    return out;
  }
  return value;
}

// cron starts the watch with a minimal PATH, so actions that live in the user's
// bin directories (herdr, royle-watch-panes.sh) would fail with ENOENT.
function actionEnv(env = {}) {
  const merged = { ...process.env, ...env };
  const home = merged.HOME || homedir();
  const parts = (merged.PATH || '/usr/local/bin:/usr/bin:/bin').split(':').filter(Boolean);
  for (const dir of [join(home, '.local/bin'), join(home, 'bin')]) {
    if (!parts.includes(dir)) parts.unshift(dir);
  }
  return { ...merged, PATH: parts.join(':') };
}

function run(spec, { timeout = 30, env = {}, cwd } = {}) {
  const opts = {
    encoding: 'utf8',
    timeout: timeout * 1000,
    cwd: expandHome(cwd),
    env: actionEnv(env),
    maxBuffer: 4 * 1024 * 1024,
  };
  if (Array.isArray(spec)) {
    if (!spec.length) return { status: 1, stdout: '', stderr: 'empty command' };
    return spawnSync(spec[0], spec.slice(1), opts);
  }
  return spawnSync('/bin/bash', ['-lc', String(spec)], opts);
}

function getPath(obj, path) {
  let cur = obj;
  for (const part of String(path).split('.')) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    cur = cur[part];
  }
  return cur;
}

function runCheck(check, cfg) {
  const timeout = check.timeout ?? cfg.default_timeout;
  const env = check.env || {};
  const cwd = check.cwd;

  if (check.type === 'command') {
    const spec = check.command || check.shell;
    return run(spec, { timeout, env, cwd });
  }

  if (check.type === 'http') {
    const args = ['-sS', '--max-time', String(timeout), '-w', '\n%{http_code}', check.url];
    const headers = check.headers || {};
    for (const [k, v] of Object.entries(headers)) args.push('-H', `${k}: ${v}`);
    if (check.method && check.method !== 'GET') args.push('-X', check.method);
    const r = spawnSync('curl', args, { encoding: 'utf8', timeout: (timeout + 5) * 1000, maxBuffer: 4 * 1024 * 1024 });
    if (r.error) return { status: 1, stdout: '', stderr: r.error.message };
    const out = r.stdout || '';
    const cut = out.lastIndexOf('\n');
    const body = cut === -1 ? '' : out.slice(0, cut);
    const status = Number(out.slice(cut + 1)) || 0;
    const okCodes = check.ok_codes || [200];
    let ok = okCodes.includes(status);
    let detail = `HTTP ${status}`;
    if (ok && check.body_contains && !body.includes(check.body_contains)) {
      ok = false;
      detail = `HTTP ${status}, body missing ${JSON.stringify(check.body_contains)}`;
    }
    if (ok && check.json) {
      try {
        const parsed = JSON.parse(body);
        const got = getPath(parsed, check.json.path);
        if (JSON.stringify(got) !== JSON.stringify(check.json.equals)) {
          ok = false;
          detail = `HTTP ${status}, ${check.json.path}=${JSON.stringify(got)}`;
        }
      } catch {
        ok = false;
        detail = `HTTP ${status}, body is not JSON`;
      }
    }
    return { status: ok ? 0 : 1, stdout: '', stderr: detail, httpStatus: status };
  }

  if (check.type === 'tcp-banner') {
    const host = check.host || '127.0.0.1';
    const readTimeout = check.read_timeout ?? 10;
    const script = `exec 3<>/dev/tcp/${host}/${check.port} || exit 1; IFS= read -r -t ${readTimeout} line <&3 || exit 2; printf '%s' "$line"`;
    const r = spawnSync('/bin/bash', ['-c', script], { encoding: 'utf8', timeout: (timeout + 5) * 1000 });
    if (r.error) return { status: 1, stdout: '', stderr: r.error.message };
    const banner = (r.stdout || '').trim();
    const ok = r.status === 0 && (!check.prefix || banner.startsWith(check.prefix));
    return { status: ok ? 0 : 1, stdout: banner, stderr: ok ? '' : `banner ${JSON.stringify(banner.slice(0, 60))} on ${host}:${check.port}` };
  }

  if (check.type === 'process') {
    const r = spawnSync('pgrep', ['-f', check.pattern], { encoding: 'utf8', timeout: timeout * 1000 });
    const ok = r.status === 0;
    return { status: ok ? 0 : 1, stdout: (r.stdout || '').trim(), stderr: ok ? '' : `no process matching ${check.pattern}` };
  }

  return { status: 1, stdout: '', stderr: `unknown check type ${check.type}` };
}

function issuesFrom(result, check) {
  const out = (result.stdout || '').trim();
  if (out.startsWith('{') || out.startsWith('[')) {
    try {
      const parsed = JSON.parse(out);
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed.issues) ? parsed.issues : [parsed];
      return list.map((x, i) => ({
        id: x.id || `issue-${i}`,
        ok: x.ok !== false,
        detail: x.detail || x.message || '',
        notify: x.notify,
        action: x.action,
        cooldown: x.cooldown,
        critical: x.critical,
        vars: x.vars || {},
      }));
    } catch {
      /* fall through to exit code */
    }
  }
  // ok_codes is an exit-code list for command checks. Every other type already
  // reduced its own protocol result (HTTP status, banner, process) to exit 0/1.
  const ok = check.type === 'command' ? (check.ok_codes || [0]).includes(result.status ?? 1) : (result.status ?? 1) === 0;
  const detail = (result.stderr || out || result.error?.message || '').trim().split('\n').slice(-3).join(' ');
  return [{ id: 'main', ok, detail, vars: {} }];
}

function actionText(a) {
  if (typeof a === 'string') return a;
  if (a.shell) return a.shell;
  return (a.command || []).join(' ');
}

function notify(cfg, text, { critical = false, dry = false } = {}) {
  if (dry) {
    logLine(cfg, `WOULD notify: ${text}`);
    return;
  }
  if (!critical && inQuiet(cfg)) {
    mkdirSync(cfg.state_dir, { recursive: true });
    appendFileSync(join(cfg.state_dir, 'notify-queue'), `${text}\n`);
    logLine(cfg, `quiet hours — queued: ${text}`);
    return;
  }
  const cmd = cfg.notify?.command;
  if (!cmd || !cmd.length) {
    logLine(cfg, `notify: ${text}`);
    return;
  }
  // cron gives the watcher a minimal PATH; actionEnv() puts ~/.local/bin and ~/bin back so
  // the notify command (herdr gram send) resolves instead of dying with ENOENT.
  const r = Array.isArray(cmd)
    ? spawnSync(cmd[0], [...cmd.slice(1), text], { encoding: 'utf8', timeout: 60 * 1000, env: actionEnv() })
    : spawnSync('/bin/bash', ['-lc', `${cmd} ${JSON.stringify(text)}`], { encoding: 'utf8', timeout: 60 * 1000, env: actionEnv() });
  if (r.status === 0) logLine(cfg, `notified: ${text}`);
  else logLine(cfg, `notify FAILED (${r.status ?? r.error?.message}): ${text}`);
}

function flushQueue(cfg, { dry = false } = {}) {
  const file = join(cfg.state_dir, 'notify-queue');
  if (!existsSync(file) || inQuiet(cfg)) return;
  let lines;
  try {
    lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
  } catch {
    return;
  }
  if (!lines.length) return;
  notify(cfg, `${cfg.notify?.prefix ? `${cfg.notify.prefix}: ` : ''}${lines.join(' — ')}`, { dry });
  if (!dry) unlinkSync(file);
}

function alreadyNotified(cfg, key) {
  const day = new Date().toISOString().slice(0, 10);
  return existsSync(join(cfg.state_dir, `notified-${key}-${day}`));
}

function markNotified(cfg, key, dry) {
  if (dry) return;
  const day = new Date().toISOString().slice(0, 10);
  mkdirSync(cfg.state_dir, { recursive: true });
  writeFileSync(join(cfg.state_dir, `notified-${key}-${day}`), '');
}

function issueKey(group, check, issue) {
  return sha(`${group.id}/${check.id}/${issue.id}`);
}

function runAction(action, vars, { cfg, policy, dry }) {
  const a = subst(action, vars);
  const text = actionText(a);
  const verdict = evaluate({ kind: 'shell', command: text }, { policy });
  if (verdict.decision !== 'allow') {
    logLine(cfg, `action ${verdict.decision}: ${text} — ${explain(verdict).split('\n')[0]}`);
    return { ran: false, decision: verdict.decision, text };
  }
  if (dry) {
    logLine(cfg, `WOULD run: ${text}`);
    return { ran: false, dry: true, text };
  }
  const spec = typeof a === 'string' ? a : a.command || a.shell;
  const r = run(spec, { timeout: a.timeout ?? cfg.default_timeout, env: a.env, cwd: a.cwd });
  const ok = r.status === 0;
  logLine(cfg, `${ok ? 'ran' : 'action FAILED'}: ${text}${ok ? '' : ` (${r.status ?? r.error?.message})`}`);
  return { ran: ok, text, status: r.status };
}

function handleIssue({ group, check, issue, cfg, policy, dry, now }) {
  const key = issueKey(group, check, issue);
  const safe = `${group.id}-${check.id}-${issue.id}`.replace(/[^A-Za-z0-9_.-]/g, '_');
  const failsFile = join(cfg.state_dir, `fails-${safe}-${key}.json`);
  const state = readJson(failsFile, { count: 0, last: 0 });

  const save = (next) => {
    if (!dry) writeJson(failsFile, next);
  };

  if (issue.ok) {
    if (state.count) save({ count: 0, last: state.last });
    return;
  }

  const threshold = check.failures ?? cfg.default_failures;
  const count = state.count + 1;
  const cooldown = issue.cooldown ?? check.cooldown ?? cfg.default_cooldown;
  if (count < threshold) {
    save({ count, last: state.last });
    logLine(cfg, `${group.id}/${check.id}: ${issue.id} failing ${count}/${threshold}${issue.detail ? ` — ${issue.detail}` : ''}`);
    return;
  }
  if (state.last && now - state.last < cooldown) {
    save({ count, last: state.last });
    logLine(cfg, `${group.id}/${check.id}: ${issue.id} cooling down (${Math.round((cooldown - (now - state.last)) / 60)}m left)`);
    return;
  }

  const text = issue.notify || check.notify || `${group.id}/${check.id}${issue.detail ? `: ${issue.detail}` : ''}`;
  const prefixed = cfg.notify?.prefix ? `${cfg.notify.prefix}: ${text}` : text;
  let result = { ran: false, decision: 'none' };
  if (issue.action || check.action) {
    result = runAction(issue.action || check.action, issue.vars, { cfg, policy, dry });
  }
  if (result.ran) {
    save({ count: 0, last: now });
    if (!alreadyNotified(cfg, key)) {
      notify(cfg, `✅ ${prefixed}`, { critical: issue.critical, dry });
      markNotified(cfg, key, dry);
    }
  } else {
    save({ count, last: state.last });
    if (result.decision === 'gate') {
      if (!alreadyNotified(cfg, `gate-${key}`)) {
        notify(cfg, `⏸ ${prefixed} — needs Blue approval; skipped.`, { critical: issue.critical, dry });
        markNotified(cfg, `gate-${key}`, dry);
      }
    } else if (result.decision === 'deny') {
      if (!alreadyNotified(cfg, `deny-${key}`)) {
        notify(cfg, `⛔ ${prefixed} — Blue denied the fix; left for a human.`, { critical: issue.critical, dry });
        markNotified(cfg, `deny-${key}`, dry);
      }
    } else if (!alreadyNotified(cfg, key)) {
      notify(cfg, `⚠️ ${prefixed}`, { critical: issue.critical, dry });
      markNotified(cfg, key, dry);
    }
  }
}

function runGroup(group, { cfg, policy, dry, now, io, verbose }) {
  let issues = 0;
  for (const check of group.checks || []) {
    const result = runCheck(check, cfg);
    for (const issue of issuesFrom(result, check)) {
      if (!issue.ok) issues++;
      handleIssue({ group, check, issue, cfg, policy, dry, now });
    }
  }
  if (verbose) io.out(`${group.id}: ${issues} issue${issues === 1 ? '' : 's'}\n`);
  return issues;
}

function due(cfg, group, { force, now }) {
  if (force) return true;
  const every = group.every ?? 60;
  const last = readJson(join(cfg.state_dir, `last-${group.id}.json`), { at: 0 }).at || 0;
  return now - last >= every;
}

function mark(cfg, group, now, dry) {
  if (!dry) writeJson(join(cfg.state_dir, `last-${group.id}.json`), { at: now });
}

function acquireLock(cfg) {
  mkdirSync(cfg.state_dir, { recursive: true });
  const file = join(cfg.state_dir, 'run.lock');
  try {
    const pid = Number(readFileSync(file, 'utf8'));
    if (pid && pid !== process.pid) {
      try {
        process.kill(pid, 0);
        return { ok: false, file, pid };
      } catch {
        /* stale lock */
      }
    }
  } catch {
    /* no lock */
  }
  writeFileSync(file, String(process.pid));
  return { ok: true, file };
}

function releaseLock(lock) {
  if (!lock.ok) return;
  try {
    unlinkSync(lock.file);
  } catch {
    /* already gone */
  }
}

export function watchMain({ policy, env = process.env, action = 'tick', groups = [], dry = false, force = false, json = false, io }) {
  const cfg = loadWatchConfig(policy, env);
  const now = Date.now();
  const selected = groups.length ? cfg.groups.filter((g) => groups.includes(g.id)) : cfg.groups;

  if (action === 'status') {
    const rows = cfg.groups.map((g) => {
      const last = readJson(join(cfg.state_dir, `last-${g.id}.json`), { at: 0 }).at || 0;
      let fails = 0;
      try {
        for (const f of readdirSync(cfg.state_dir)) {
          if (!f.startsWith(`fails-${g.id}-`)) continue;
          const st = readJson(join(cfg.state_dir, f), { count: 0 });
          if (st.count) fails++;
        }
      } catch {
        /* no state yet */
      }
      return { id: g.id, pack: g.pack, every: g.every ?? 60, checks: (g.checks || []).length, last: last || null, failing: fails };
    });
    if (json) {
      io.out(`${JSON.stringify({ state_dir: cfg.state_dir, log: cfg.log, quiet: inQuiet(cfg), groups: rows }, null, 2)}\n`);
    } else {
      io.out(`state: ${cfg.state_dir}\nlog:   ${cfg.log}\nquiet: ${inQuiet(cfg) ? 'yes' : 'no'}\n\n`);
      io.out(`${'GROUP'.padEnd(18)} ${'EVERY'.padEnd(7)} ${'CHECKS'.padEnd(7)} ${'FAILING'.padEnd(8)} LAST\n`);
      for (const r of rows) {
        io.out(`${r.id.padEnd(18)} ${String(r.every).padEnd(7)} ${String(r.checks).padEnd(7)} ${String(r.failing).padEnd(8)} ${r.last ? new Date(r.last).toISOString() : 'never'}\n`);
      }
    }
    return 0;
  }

  if (!selected.length) {
    io.err(`watch: no groups${groups.length ? ` matched ${groups.join(', ')}` : ' in the pack'}\n`);
    return 1;
  }

  const lock = acquireLock(cfg);
  if (!lock.ok) {
    logLine(cfg, `another watch holds the lock (pid ${lock.pid}) — skipping ${action}`);
    return 0;
  }
  let total = 0;
  try {
    logLine(cfg, `start ${action} (dry=${dry} force=${force})`);
    flushQueue(cfg, { dry });
    for (const group of selected) {
      if (action === 'tick' && !due(cfg, group, { force, now })) continue;
      total += runGroup(group, { cfg, policy, dry, now, io, verbose: action === 'run' });
      mark(cfg, group, now, dry);
    }
    logLine(cfg, `end ${action} issues=${total}`);
  } finally {
    releaseLock(lock);
  }
  if (action === 'run') io.out(`${total} issue${total === 1 ? '' : 's'}\n`);
  return 0;
}
