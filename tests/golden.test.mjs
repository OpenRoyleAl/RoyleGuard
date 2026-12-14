// Golden corpus: locks the public engine's full audit output across every verdict
// class and every injection operation. The texts are hand-written or bundled
// examples; the expected audits were produced by the calibrated engine and are
// checked by both this test and tests/selfcheck.py.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const engine = createRequire(import.meta.url)('../engine.js');
const cases = readFileSync(new URL('./golden.jsonl', import.meta.url), 'utf8')
  .split('\n')
  .filter((line) => line.trim())
  .map((line) => JSON.parse(line));

const VERDICTS = ['OBJECTIVE', 'CALCIFYING', 'SUB-GATE', 'PSEUDO-NEUTRAL', 'APOPHATIC',
  'CREATIVE', 'SELF-EVIDENT', 'DIRECTLY OBSERVABLE', 'EMPTY'];
const OPERATIONS = ['ACTOR DELETED (agentless passive)',
  'AGENCY INVERTED (actor demoted after verb)', 'AGENCY INVERTED (role swap)',
  'JARGON SUBSTITUTION', 'OMISSION'];

test('golden corpus covers every verdict', () => {
  const got = new Set(cases.map((c) => c.audit.verdict));
  for (const v of VERDICTS) assert.ok(got.has(v), `missing verdict ${v}`);
});

test('golden corpus covers every operation family', () => {
  const got = new Set(cases.flatMap((c) => Object.keys(c.audit.operations)));
  for (const k of OPERATIONS) assert.ok(got.has(k), `missing operation ${k}`);
});

for (const c of cases) {
  test(`golden: ${c.id}`, () => {
    assert.deepEqual(engine.audit(c.text), c.audit);
  });
}
