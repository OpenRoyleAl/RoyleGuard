import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../src/cli.mjs';
import { acquire, release, listLocks, breakLock } from '../src/lock.mjs';
import { isMutating, targetsOf, lockConflicts } from '../src/targets.mjs';
import { mintToken } from '../src/approval.mjs';

const env = () => ({ ROYLE_LOCK_DIR: mkdtempSync(join(tmpdir(), 'rg-locks-')) });

async function cli(argv, e) {
  let out = '';
  let err = '';
  const code = await main(argv, e, { out: (s) => (out += s), err: (s) => (err += s) });
  return { code, out, err };
}

test('only one of two agents wins a lock; the loser sees who holds it', () => {
  const e = env();
  const a = acquire({ target: 'repo:/w/x', owner: 'a', ttlSec: 60 }, e);
  const b = acquire({ target: 'repo:/w/x', owner: 'b', ttlSec: 60 }, e);
  assert.equal(a.ok, true);
  assert.equal(b.ok, false);
  assert.equal(b.held.owner, 'a');
});

test('the owner can renew; others cannot release', () => {
  const e = env();
  acquire({ target: 't', owner: 'a', ttlSec: 60 }, e);
  assert.equal(acquire({ target: 't', owner: 'a', ttlSec: 120 }, e).ok, true);
  assert.equal(release({ target: 't', owner: 'b' }, e).ok, false);
  assert.equal(release({ target: 't', owner: 'a' }, e).ok, true);
  assert.equal(listLocks(e).length, 0);
});

test('expired locks are taken over', () => {
  const e = env();
  const t0 = 1_000_000;
  acquire({ target: 't', owner: 'a', ttlSec: 10 }, e, t0);
  assert.equal(acquire({ target: 't', owner: 'b', ttlSec: 10 }, e, t0 + 5_000).ok, false);
  assert.equal(acquire({ target: 't', owner: 'b', ttlSec: 10 }, e, t0 + 11_000).ok, true);
});

test('a pid-bound lock from a dead process is taken over', () => {
  const e = env();
  const dead = spawnSync(process.execPath, ['-e', '0']).pid; // exited, pid is gone
  acquire({ target: 't', owner: 'a', ttlSec: 3600, pidBound: true, pid: dead }, e);
  assert.equal(acquire({ target: 't', owner: 'b', ttlSec: 60 }, e).ok, true);
});

test('mutating vs read-only classification', () => {
  const m = (c) => isMutating({ kind: 'shell', command: c });
  for (const c of ['git commit -am x', 'git push origin main', 'rm -rf dist', 'echo hi > out.txt', 'cf deploy', 'npm install', 'sed -i s/a/b/ f', 'curl -X POST https://x.example/api']) assert.equal(m(c), true, c);
  for (const c of ['git status', 'git log --oneline', 'ls -la', 'cat README.md', 'cf d1 list', 'curl https://x.example', 'git diff && git log']) assert.equal(m(c), false, c);
});

test('targets: repo, push ref, cf resource, deploy name', () => {
  const keys = (a) => targetsOf(a).map((t) => t.key);
  assert.ok(keys({ kind: 'shell', command: 'git commit -am x', repo: '/w/x' }).includes('repo:/w/x'));
  assert.ok(keys({ kind: 'shell', command: 'git push origin dev', repo: '/w/x' }).includes('push:/w/x:origin:dev'));
  assert.ok(keys({ kind: 'shell', command: 'cf d1 execute prod-db --command "UPDATE t SET a=1"' }).includes('cf:d1:prod-db'));
  assert.ok(keys({ kind: 'shell', command: 'cf deploy --name w1' }).includes('deploy:w1'));
  assert.ok(keys({ kind: 'tool', tool: 'x.update', args: { worker: 'w2' } }).includes('tool:worker:w2'));
});

test('conflicts ignore your own, expired and unrelated locks', () => {
  const act = { kind: 'shell', command: 'git commit -am x', repo: '/w/x' };
  const now = 1000;
  const held = [
    { target: 'repo:/w/x', owner: 'me', expires: now + 100 },
    { target: 'repo:/w/y', owner: 'b', expires: now + 100 },
    { target: 'repo:/w/x', owner: 'b', expires: now - 1 },
  ];
  assert.deepEqual(lockConflicts(act, { owner: 'me', held, now }), []);
  assert.equal(lockConflicts(act, { owner: 'z', held: [{ target: 'repo:/w/x', owner: 'b', expires: now + 5 }], now }).length, 1);
});

test('cli: acquire, check gates the other agent, release frees it', async () => {
  const e = env();
  const repo = mkdtempSync(join(tmpdir(), 'rg-repo-'));
  spawnSync('git', ['init', '-q', repo]);
  const base = { ...e };
  assert.equal((await cli(['lock', 'acquire', '--repo', repo, '--owner', 'agent-a', '--note', 'refactor'], base)).code, 0);
  const blocked = await cli(['check', '--cmd', 'git commit -am x', '--cwd', repo, '--owner', 'agent-b', '--json'], base);
  assert.equal(blocked.code, 2);
  assert.ok(JSON.parse(blocked.out).hits.some((h) => h.rule === 'lock-conflict'));
  assert.equal((await cli(['check', '--cmd', 'git commit -am x', '--cwd', repo, '--owner', 'agent-a', '--quiet'], base)).code, 0);
  assert.equal((await cli(['check', '--cmd', 'git status', '--cwd', repo, '--owner', 'agent-b', '--quiet'], base)).code, 0);
  assert.equal((await cli(['lock', 'acquire', '--repo', repo, '--owner', 'agent-b'], base)).code, 2);
  assert.equal((await cli(['lock', 'release', '--repo', repo, '--owner', 'agent-b'], base)).code, 2);
  assert.equal((await cli(['lock', 'release', '--repo', repo, '--owner', 'agent-a'], base)).code, 0);
  assert.equal((await cli(['check', '--cmd', 'git commit -am x', '--cwd', repo, '--owner', 'agent-b', '--quiet'], base)).code, 0);
});

test('cli: break needs a signed token, a flag is not enough', async () => {
  const e = { ...env(), ROYLE_APPROVAL_KEY: 'k' };
  acquire({ target: 'repo:/w/q', owner: 'a', ttlSec: 60 }, e);
  assert.equal((await cli(['lock', 'break', '--target', 'repo:/w/q', '--approve', 'lock-override'], e)).code, 2);
  assert.equal(listLocks(e).length, 1);
  const tok = mintToken({ key: 'k', scope: 'lock-override', ttlSec: 60 });
  assert.equal((await cli(['lock', 'break', '--target', 'repo:/w/q', '--token', tok], e)).code, 0);
  assert.equal(listLocks(e).length, 0);
  assert.equal(breakLock({ target: 'nothing' }, e).reason, 'not held');
});

test('cli run: holds the lock while a mutating command runs, then frees it', async () => {
  const e = env();
  const repo = mkdtempSync(join(tmpdir(), 'rg-run-'));
  mkdirSync(join(repo, 'd'));
  spawnSync('git', ['init', '-q', repo]);
  const prev = process.cwd();
  process.chdir(repo);
  try {
    const r = await cli(['run', '--owner', 'agent-a', '--', 'touch', 'file.txt'], e);
    assert.equal(r.code, 0);
    assert.equal(listLocks(e).length, 0);
    acquire({ target: `repo:${repo}`, owner: 'agent-b', ttlSec: 60 }, e);
    const r2 = await cli(['run', '--owner', 'agent-a', '--', 'touch', 'other.txt'], e);
    assert.equal(r2.code, 2);
  } finally {
    process.chdir(prev);
  }
});
