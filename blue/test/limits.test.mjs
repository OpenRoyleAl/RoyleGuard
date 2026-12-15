import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LIMITS_TABLE, UNKNOWN_LIMITS, limitsFor, parseModelId, bucketKey,
  newBucket, checkBucket, recordRequest, record429, bucketLine,
} from '../src/limits.mjs';

test('the 1214 row is 20 rpm per account per model', () => {
  const l = limitsFor('workers-ai/@cf/deepseek-ai/deepseek-v4.1-flash-1214');
  assert.equal(l.rpm, 20);
  assert.equal(l.windowMs, 60_000);
  assert.equal(l.key, 'workers-ai/@cf/deepseek-ai/deepseek-v4.1-flash-1214');
  assert.match(l.source, /20 inference requests\/min per account per model/);
});

test('a bare @cf model id resolves to workers-ai, and unknown models fall back conservatively', () => {
  assert.deepEqual(parseModelId('@cf/deepseek-ai/deepseek-v4.1-flash-1214'), {
    provider: 'workers-ai', model: '@cf/deepseek-ai/deepseek-v4.1-flash-1214',
  });
  const unknown = limitsFor('acme/whatever');
  assert.equal(unknown.key, 'default');
  assert.equal(unknown.rpm, UNKNOWN_LIMITS.rpm);
  assert.ok(unknown.rpm < 20);
  const wild = limitsFor('workers-ai/@cf/some/other');
  assert.equal(wild.key, 'workers-ai/*');
  const over = limitsFor('workers-ai/@cf/deepseek-ai/deepseek-v4.1-flash-1214', { override: { rpm: 40 } });
  assert.equal(over.rpm, 40);
});

test('buckets are keyed per account + provider + model', () => {
  assert.notEqual(bucketKey('acct1', 'workers-ai', 'm'), bucketKey('acct2', 'workers-ai', 'm'));
  assert.notEqual(bucketKey('acct1', 'workers-ai', 'm'), bucketKey('acct1', 'mimo', 'm'));
  assert.match(bucketKey('a/b c', 'workers-ai', '@cf/x/y'), /^[A-Za-z0-9._-]+$/);
});

test('a burst waits at the rpm edge and clears one window later', () => {
  const limits = limitsFor('workers-ai/@cf/deepseek-ai/deepseek-v4.1-flash-1214');
  const now = 1_700_000_000_000;
  let b = newBucket(now);
  for (let i = 0; i < 20; i++) {
    assert.equal(checkBucket(b, now + i, limits).allow, true);
    b = recordRequest(b, now + i, limits);
  }
  const blocked = checkBucket(b, now + 25, limits);
  assert.equal(blocked.allow, false);
  assert.equal(blocked.reason, 'rpm_window');
  assert.ok(blocked.waitMs > 0 && blocked.waitMs <= 60_000);
  assert.equal(checkBucket(b, now + 60_001, limits).allow, true);
});

test('a 429 cools the bucket and honours retry-after, clamped to the window', () => {
  const limits = limitsFor('workers-ai/@cf/deepseek-ai/deepseek-v4.1-flash-1214');
  const now = 1_700_000_000_000;
  let b = recordRequest(newBucket(now), now, limits);
  b = record429(b, now + 500, 30_000, limits);
  const c = checkBucket(b, now + 1_000, limits);
  assert.equal(c.allow, false);
  assert.equal(c.reason, '429_cooldown');
  assert.equal(c.waitMs, 29_500);
  assert.equal(checkBucket(b, now + 31_000, limits).allow, true);
  const clamped = record429(newBucket(now), now, 9_999_999, limits);
  assert.ok(clamped.cooldownUntil - now <= 60_000);
  assert.match(bucketLine(b, now + 1_000, limits), /429s 1/);
  assert.match(bucketLine(b, now + 1_000, limits), /waiting 30s \(429_cooldown\)/);
});
