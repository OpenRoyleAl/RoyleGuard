// Repo and target conflict locking, the file-backed half. One small JSON file per target.
// Atomic create ("wx") means two agents cannot both win the same lock. Stale locks (expired, or
// owned by a dead process on this host) are taken over. Zero tokens, zero network.
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync, unlinkSync, renameSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir, hostname } from 'node:os';
import { execFileSync } from 'node:child_process';

export function lockDir(env = process.env) {
  if (env.ROYLE_LOCK_DIR) return env.ROYLE_LOCK_DIR;
  const base = env.XDG_STATE_HOME || join(homedir(), '.local', 'state');
  return join(base, 'royle-guard', 'locks');
}

export function ownerId(env = process.env) {
  if (env.ROYLE_OWNER) return env.ROYLE_OWNER;
  if (env.HERDR_PANE_ID) return `herdr:${env.HERDR_PANE_ID}`;
  return `pid:${process.ppid}@${hostname()}`;
}

/** Resolve the git root for a directory, or null when it is not in a repo. */
export function repoRoot(cwd) {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }).toString().trim() || null;
  } catch {
    return null;
  }
}

const fileFor = (dir, target) => join(dir, `${createHash('sha256').update(target).digest('hex').slice(0, 24)}.json`);

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

function isStale(l, now) {
  if (l.expires && l.expires <= now) return true;
  if (l.host === hostname() && l.pid && !alive(l.pid) && l.pidBound) return true;
  return false;
}

function readLock(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

/** All live locks. Stale ones are skipped (and swept when sweep is true). */
export function listLocks(env = process.env, { now = Date.now(), sweep = false } = {}) {
  const dir = lockDir(env);
  if (!existsSync(dir)) return [];
  const out = [];
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.json')) continue;
    const path = join(dir, f);
    const l = readLock(path);
    if (!l) continue;
    if (isStale(l, now)) {
      if (sweep) {
        try {
          unlinkSync(path);
        } catch {
          /* raced with another sweeper */
        }
      }
      continue;
    }
    out.push(l);
  }
  return out;
}

/**
 * Try to take a lock. Returns { ok:true, lock } or { ok:false, held }.
 * The same owner re-acquiring renews it. pidBound ties the lock to the owning process, so a crashed
 * `run` wrapper never leaves a target stuck.
 */
export function acquire({ target, owner, ttlSec = 900, note = '', pidBound = false, pid = process.pid }, env = process.env, now = Date.now()) {
  const dir = lockDir(env);
  mkdirSync(dir, { recursive: true });
  const path = fileFor(dir, target);
  const lock = { target, owner, host: hostname(), pid, pidBound, since: now, expires: now + ttlSec * 1000, note };
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      writeFileSync(path, JSON.stringify(lock), { flag: 'wx', mode: 0o600 });
      return { ok: true, lock };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
    const cur = readLock(path);
    if (cur && cur.owner !== owner && !isStale(cur, now)) return { ok: false, held: cur };
    // Same owner (renew) or stale: replace atomically.
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(lock), { mode: 0o600 });
    renameSync(tmp, path);
    const after = readLock(path);
    if (after && after.owner === owner && after.since === lock.since) return { ok: true, lock };
  }
  return { ok: false, held: readLock(path) };
}

/** Release a lock you own. Returns { ok, reason }. Breaking someone else's lock is `breakLock`. */
export function release({ target, owner }, env = process.env) {
  const path = fileFor(lockDir(env), target);
  const cur = readLock(path);
  if (!cur) return { ok: true, reason: 'not held' };
  if (cur.owner !== owner) return { ok: false, reason: `held by ${cur.owner}` };
  unlinkSync(path);
  return { ok: true, reason: 'released' };
}

/** Remove a lock regardless of owner. The CLI only calls this behind a signed lock-override token. */
export function breakLock({ target }, env = process.env) {
  const path = fileFor(lockDir(env), target);
  const cur = readLock(path);
  if (!cur) return { ok: true, reason: 'not held', was: null };
  unlinkSync(path);
  return { ok: true, reason: 'broken', was: cur };
}
