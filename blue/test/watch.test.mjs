import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { compose, validatePack } from '../src/packs.mjs';
import { watchMain, inQuiet, expandHome } from '../src/watch.mjs';

const io = { out: () => {}, err: () => {} };
const shq = (s) => s.replace(/'/g, `'\\''`);

function fixture(watch, rules = []) {
  const dir = mkdtempSync(join(tmpdir(), 'royle-watch-'));
  const notify = join(dir, 'notify.log');
  const pack = {
    id: 'test-watch',
    version: 1,
    rules,
    watch: {
      state_dir: join(dir, 'state'),
      log: join(dir, 'watch.log'),
      notify: { command: ['/bin/sh', '-c', `printf '%s\\n' "$1" >> '${shq(notify)}'`, '--'], prefix: 'test' },
      ...watch,
    },
  };
  validatePack(pack);
  return { dir, notify, pack, policy: compose([pack]) };
}

const run = (policy, opts = {}) =>
  watchMain({ policy, env: { ...process.env, HOME: tmpdir() }, action: 'run', force: true, io, ...opts });

test('watch: two consecutive failures trigger the gated action', () => {
  const dir = mkdtempSync(join(tmpdir(), 'royle-watch-'));
  const out = join(dir, 'action');
  const { policy } = fixture(
    {
      groups: [
        {
          id: 'g',
          every: 1,
          checks: [
            {
              id: 'c',
              type: 'command',
              command: ['/bin/false'],
              failures: 2,
              action: { command: ['/bin/sh', '-c', `printf ran >> '${shq(out)}'`] },
            },
          ],
        },
      ],
    },
  );
  run(policy);
  assert.equal(existsSync(out), false, 'must not act before the threshold');
  run(policy);
  assert.equal(readFileSync(out, 'utf8'), 'ran');
  rmSync(dir, { recursive: true, force: true });
});

test('watch: a Blue gate stops the action and notifies once', () => {
  const dir = mkdtempSync(join(tmpdir(), 'royle-watch-'));
  const out = join(dir, 'action');
  const { policy, notify } = fixture(
    {
      groups: [
        {
          id: 'g',
          every: 1,
          checks: [
            {
              id: 'c',
              type: 'command',
              command: ['/bin/false'],
              failures: 1,
              action: { command: ['/bin/sh', '-c', `printf ran >> '${shq(out)}'`] },
            },
          ],
        },
      ],
    },
    [{ id: 'gate-fix', effect: 'gate', scope: 'watch-fix', match: { command: ['^/bin/sh -c printf ran'] } }],
  );
  run(policy);
  assert.equal(existsSync(out), false, 'gated action must not run');
  const text = readFileSync(notify, 'utf8');
  assert.match(text, /needs Blue approval/);
  run(policy);
  assert.equal(readFileSync(notify, 'utf8'), text, 'gate notice is deduped per day');
  rmSync(dir, { recursive: true, force: true });
});

test('watch: dry run reports but never acts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'royle-watch-'));
  const out = join(dir, 'action');
  const { policy, dir: stateDir } = fixture({
    groups: [
      {
        id: 'g',
        every: 1,
        checks: [
          {
            id: 'c',
            type: 'command',
            command: ['/bin/false'],
            failures: 1,
            action: { command: ['/bin/sh', '-c', `printf ran >> '${shq(out)}'`] },
          },
        ],
      },
    ],
  });
  run(policy, { dry: true });
  assert.equal(existsSync(out), false);
  assert.deepEqual(readdirSync(join(stateDir, 'state')), [], 'dry run must not write state or leave a lock');
  rmSync(dir, { recursive: true, force: true });
  rmSync(stateDir, { recursive: true, force: true });
});

test('watch: command check reads JSON issues and vars into the action', () => {
  const dir = mkdtempSync(join(tmpdir(), 'royle-watch-'));
  const out = join(dir, 'action');
  const issue = JSON.stringify({ issues: [{ id: 'pane-1', ok: false, detail: 'stuck', vars: { pane: 'w1:p1' }, action: { command: ['/bin/sh', '-c', `printf '%s' '{pane}' >> '${shq(out)}'`] } }] });
  const { policy } = fixture({
    groups: [{ id: 'g', every: 1, checks: [{ id: 'c', type: 'command', command: ['/bin/echo', issue], failures: 1 }] }],
  });
  run(policy);
  assert.equal(readFileSync(out, 'utf8'), 'w1:p1');
  rmSync(dir, { recursive: true, force: true });
});

test('watch: http status and json assertions', async () => {
  // The engine spawns curl synchronously, so the test server must live in another
  // process or it could never accept a connection while the event loop is blocked.
  const serverDir = mkdtempSync(join(tmpdir(), 'royle-watch-srv-'));
  const serverScript = join(serverDir, 'server.mjs');
  writeFileSync(
    serverScript,
    `import { createServer } from 'node:http';
const s = createServer((req, res) => {
  res.writeHead(req.url === '/ok' ? 200 : 503, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ ok: req.url === '/ok' }));
});
s.listen(0, '127.0.0.1', () => console.log(s.address().port));
`,
  );
  const child = spawn(process.execPath, [serverScript], { stdio: ['ignore', 'pipe', 'inherit'] });
  const port = await new Promise((resolve, reject) => {
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d;
      const first = buf.split('\n')[0].trim();
      if (/^\d+$/.test(first)) resolve(Number(first));
    });
    child.on('error', reject);
    child.on('exit', (code) => reject(new Error(`test server exited ${code}`)));
  });
  try {
    const { policy, dir } = fixture({
      groups: [
        {
          id: 'web',
          every: 1,
          checks: [
            { id: 'ok', type: 'http', url: `http://127.0.0.1:${port}/ok`, ok_codes: [200], json: { path: 'ok', equals: true } },
            { id: 'bad', type: 'http', url: `http://127.0.0.1:${port}/bad`, ok_codes: [200], failures: 1 },
          ],
        },
      ],
    });
    run(policy);
    const log = readFileSync(join(dir, 'watch.log'), 'utf8');
    assert.match(log, /web\/bad: HTTP 503/);
    assert.doesNotMatch(log, /web\/ok/);
    rmSync(dir, { recursive: true, force: true });
  } finally {
    child.kill();
    rmSync(serverDir, { recursive: true, force: true });
  }
});

test('watch: quiet hours queue notifications and a later pass flushes them', () => {
  // 0..24 always contains the current hour, so the test cannot flake at an hour boundary.
  const quiet = { tz: 'UTC', start: 0, end: 24 };
  const { policy, notify, dir } = fixture({
    quiet_hours: quiet,
    groups: [{ id: 'g', every: 1, checks: [{ id: 'c', type: 'command', command: ['/bin/false'], failures: 1 }] }],
  });
  assert.equal(inQuiet({ quiet_hours: quiet }), true);
  assert.equal(inQuiet({ quiet_hours: { tz: 'UTC', start: 0, end: 12 } }, new Date('2026-01-01T13:00:00Z')), false);
  assert.equal(inQuiet({ quiet_hours: { tz: 'UTC', start: 23, end: 7 } }, new Date('2026-01-01T02:00:00Z')), true);
  run(policy);
  assert.equal(existsSync(notify), false, 'quiet hours must queue, not send');
  assert.ok(existsSync(join(dir, 'state', 'notify-queue')));
  // Turn quiet hours off and tick again: the queued text is delivered.
  policy.rawPacks[0].watch.quiet_hours = null;
  watchMain({ policy, env: { ...process.env, HOME: tmpdir() }, action: 'run', force: true, io });
  assert.match(readFileSync(notify, 'utf8'), /g\/c/);
  rmSync(dir, { recursive: true, force: true });
});

test('watch: validation rejects an unknown check type', () => {
  assert.throws(
    () => validatePack({ id: 'p', version: 1, watch: { groups: [{ id: 'g', checks: [{ id: 'c', type: 'magic' }] }] } }),
    /type must be one of/,
  );
});

test('expandHome only expands a leading ~', () => {
  assert.equal(expandHome('~/x', { HOME: '/h' }), '/h/x');
  assert.equal(expandHome('/a/~/x', { HOME: '/h' }), '/a/~/x');
  assert.equal(expandHome('~', { HOME: '/h' }), '/h');
});
