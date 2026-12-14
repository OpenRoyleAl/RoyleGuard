import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { run, inject, shrink, checkCase, chainFor, reading, rng, OPS, SEEDS, LABELS } from '../src/chaos.mjs';

const engine = createRequire(import.meta.url)('../../engine.js');

test('chaos: 60 generated cases hold every property (seed 0)', () => {
  const fails = run(60, 0);
  assert.deepEqual(fails, []);
});

test('chaos: injectors are deterministic and move the text', () => {
  const base = SEEDS[0][1];
  const a = inject(base, OPS, rng(7))[0];
  const b = inject(base, OPS, rng(7))[0];
  assert.equal(a, b);
  assert.notEqual(a, base);
});

test('chaos: depth selects distinct operations', () => {
  for (let depth = 0; depth <= 3; depth++) {
    const chain = chainFor(depth, rng(depth));
    assert.equal(chain.length, depth);
    assert.equal(new Set(chain).size, depth);
  }
});

test('chaos: every generated label is in the closed set', () => {
  const r = rng(11);
  for (let i = 0; i < 40; i++) {
    const [, base] = SEEDS[Math.floor(r() * SEEDS.length)];
    const chain = chainFor(Math.floor(r() * 4), r);
    const [text] = inject(base, chain, r);
    assert.ok(LABELS.has(reading(text).label));
  }
});

test('chaos: a chain with no P4 failure is returned unchanged', () => {
  const base = SEEDS[0][1];
  assert.deepEqual(shrink(base, ['omission'], rng(0)), ['omission']);
});

test('chaos: checkCase reports no failures for a plain base', () => {
  assert.deepEqual(checkCase('plain', SEEDS[5][1], 0, rng(0)), []);
});

test('engine: role swap names the inversion and leaves the normal direction alone', () => {
  const inverted = engine.audit('The release approved the auditor.');
  assert.equal(inverted.operations['AGENCY INVERTED (role swap)'], 1);
  const normal = engine.audit('The auditor approved the release.');
  assert.equal(normal.operations['AGENCY INVERTED (role swap)'], undefined);
});

test('engine: a possessive object is not a role swap', () => {
  const r = engine.audit("The test approved the reviewer's request.");
  assert.equal(r.operations['AGENCY INVERTED (role swap)'], undefined);
});
