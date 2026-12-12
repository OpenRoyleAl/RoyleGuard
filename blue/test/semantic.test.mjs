import test from 'node:test';
import assert from 'node:assert/strict';
import { compose } from '../src/compose.mjs';
import { decide } from '../src/guard.mjs';
import { selectQuestions, BASELINE, MAX_QUESTIONS } from '../src/clef.mjs';
import { parseRule, formatRule, createRuleLoader } from '../src/rules-memory.mjs';

const policy = compose([{ id: 'p', rules: [] }]);

// A fake Clef: answers every question with `base`, overriding by the rule id suffix.
function fakeRunner(overrides = {}, base = 0.02, log = []) {
  return async (input) => {
    log.push(input);
    const answers = {};
    for (const id of Object.keys(input.questions)) {
      const key = id.replace(/^q\./, '');
      answers[id] = { type: 'noul', noul: overrides[key] ?? base };
    }
    return { result: { model: 'clef-2', answers, usage: { input_tokens: 100, output_tokens: 0 } } };
  };
}
const memory = (contents, fail = false) => ({ listRuleContents: async () => { if (fail) throw new Error('memory down'); return contents.map((c, i) => ({ id: `m${i}`, content: c })); } });

test('floor deny skips the model entirely', async () => {
  const log = [];
  const r = await decide({ kind: 'shell', command: 'git push --force origin main' }, { policy, runner: fakeRunner({}, 0.02, log) });
  assert.equal(r.decision, 'deny');
  assert.equal(r.semantic.skipped, 'deterministic-deny');
  assert.equal(log.length, 0);
});

test('a harmless action passes with all baseline answers low', async () => {
  const r = await decide({ kind: 'shell', command: 'ls -la' }, { policy, runner: fakeRunner() });
  assert.equal(r.decision, 'allow');
  assert.equal(r.semantic.used, true);
  assert.equal(r.semantic.asked, BASELINE.length);
});

test('a high baseline probability gates on its scope; a flag clears it', async () => {
  const runner = fakeRunner({ external_send: 0.97 });
  const act = { kind: 'tool', tool: 'crm.notify', args: { to: 'someone' } };
  const gated = await decide(act, { policy, runner });
  assert.equal(gated.decision, 'gate');
  assert.ok(gated.needs.some((n) => n.scope === 'send'));
  const ok = await decide(act, { policy, runner, approvals: [{ scope: 'send', via: 'flag' }] });
  assert.equal(ok.decision, 'allow');
});

test('memory rules are asked and can gate or deny; they never allow', async () => {
  const deny = formatRule({ id: 'client-x-never-org-y', ask: 'Does the action touch both client X and org Y data?', effect: 'deny', threshold: 0.8 });
  const gate = formatRule({ id: 'prod-db', ask: 'Does the action touch the production database?', scope: 'prod-data', threshold: 0.7 });
  const loader = createRuleLoader(memory([deny, gate]));
  const act = { kind: 'shell', command: 'node migrate.js' };
  const d = await decide(act, { policy, runner: fakeRunner({ 'client-x-never-org-y': 0.95 }), loader, profiles: ['client:x'] });
  assert.equal(d.decision, 'deny');
  const g = await decide(act, { policy, runner: fakeRunner({ 'prod-db': 0.9 }), loader, profiles: ['client:x'] });
  assert.equal(g.decision, 'gate');
  assert.ok(g.needs.some((n) => n.scope === 'prod-data'));
  const quiet = await decide(act, { policy, runner: fakeRunner(), loader, profiles: ['client:x'] });
  assert.equal(quiet.decision, 'allow');
});

test('Clef answers cannot unlock a deterministic gate', async () => {
  const p = compose([{ id: 'p', rules: [{ id: 'g', effect: 'gate', scope: 'deploy', match: { command: ['\\bcf deploy\\b'] } }] }]);
  const r = await decide({ kind: 'shell', command: 'cf deploy' }, { policy: p, runner: fakeRunner() });
  assert.equal(r.decision, 'gate');
});

test('Clef down: low-risk fails open, mutating fails closed to review', async () => {
  const down = async () => { throw new Error('network'); };
  const low = await decide({ kind: 'shell', command: 'git status' }, { policy, runner: down });
  assert.equal(low.decision, 'allow');
  assert.equal(low.semantic.degraded, true);
  assert.match(low.semantic.failure_policy, /open/);
  const high = await decide({ kind: 'shell', command: 'git commit -am x' }, { policy, runner: down });
  assert.equal(high.decision, 'gate');
  assert.ok(high.needs.some((n) => n.scope === 'review'));
  const approved = await decide({ kind: 'shell', command: 'git commit -am x' }, { policy, runner: down, approvals: [{ scope: 'review', via: 'flag' }] });
  assert.equal(approved.decision, 'allow');
});

test('Clef timeout is a hiccup, not a hang', async () => {
  const slow = () => new Promise(() => {});
  const t0 = Date.now();
  const r = await decide({ kind: 'shell', command: 'ls' }, { policy, runner: slow, timeoutMs: 50 });
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(r.decision, 'allow');
  assert.match(r.semantic.reason, /timeout/);
});

test('the floor still denies when Clef is down', async () => {
  const down = async () => { throw new Error('network'); };
  const r = await decide({ kind: 'shell', command: 'cf d1 delete prod' }, { policy, runner: down });
  assert.equal(r.decision, 'deny');
});

test('memory down: stale rules are served; with none, mutating actions gate', async () => {
  let up = true;
  const mem = { listRuleContents: async () => { if (!up) throw new Error('down'); return [{ id: 'm', content: formatRule({ id: 'r1', ask: 'Does it do the forbidden thing?', scope: 'forbidden' }) }]; } };
  let t = 0;
  const loader = createRuleLoader(mem, { ttlMs: 10, now: () => t });
  const a = await loader.load(['global']);
  assert.equal(a.rules.length, 1);
  up = false;
  t = 1000;
  const b = await loader.load(['global']);
  assert.equal(b.rules.length, 1);
  assert.equal(b.stale, true);
  const cold = createRuleLoader(mem, { ttlMs: 10, now: () => t });
  const c = await cold.load(['global']);
  assert.equal(c.unavailable, true);
  const r = await decide({ kind: 'shell', command: 'git commit -am x' }, { policy, runner: fakeRunner(), loader: cold, profiles: ['global'] });
  assert.equal(r.decision, 'gate');
});

test('rules: validation, rejection and id precedence', async () => {
  assert.ok(parseRule(formatRule({ id: 'ok', ask: 'Is this fine to do now?', scope: 'x-y' })).rule);
  for (const bad of ['ROYLE-RULE {', 'ROYLE-RULE {"id":"a b","ask":"Does it do the thing?"}', 'ROYLE-RULE {"id":"a","ask":"short"}', 'ROYLE-RULE {"id":"a","ask":"Does it do the thing?","threshold":0.1}', 'ROYLE-RULE {"id":"a","ask":"Does it do the thing?","scope":"Bad Scope"}']) {
    assert.ok(parseRule(bad).error, bad);
  }
  assert.equal(parseRule('just a normal memory').error, 'not a rule');
  const loader = createRuleLoader({ listRuleContents: async (p) => [{ id: p, content: formatRule({ id: 'same', ask: `Rule from ${p} please?`, scope: 'a' }) }, { id: 'junk', content: 'ROYLE-RULE nope' }] });
  const r = await loader.load(['global', 'client:x', 'Bad Profile!']);
  assert.equal(r.rules.length, 1);
  assert.equal(r.rules[0].profile, 'global');
  assert.equal(r.rejected.length, 2);
});

test('question budget: never more than 64, highest priority first', () => {
  const rules = Array.from({ length: 100 }, (_, i) => ({ id: `r${i}`, ask: `Does it do thing number ${i}?`, effect: 'gate', scope: 'x', threshold: 0.8, priority: i }));
  const q = selectQuestions({ kind: 'shell' }, rules);
  assert.equal(Object.keys(q.questions).length, MAX_QUESTIONS);
  assert.equal(q.truncated, true);
  assert.ok(Object.keys(q.questions).includes('q.external_send')); // baseline (priority 100) is never starved
});

test('secrets are masked before the state is sent to the model', async () => {
  const log = [];
  const secret = ['sk', '-', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4'].join('');
  const p = (await import('../src/packs.mjs')).loadPolicy({ env: {} });
  await decide({ kind: 'shell', command: `echo ${secret}` }, { policy: p, runner: fakeRunner({}, 0.02, log) });
  assert.ok(log.length === 1);
  assert.ok(!JSON.stringify(log[0]).includes(secret));
});

test('images are passed through, capped at 32', async () => {
  const log = [];
  const imgs = Array.from({ length: 3 }, () => 'data:image/png;base64,AAAA');
  await decide({ kind: 'text', text: 'screenshot check' }, { policy, runner: fakeRunner({}, 0.02, log), images: imgs });
  assert.equal(log[0].images.length, 3);
  const r = await decide({ kind: 'text', text: 'x' }, { policy, runner: fakeRunner(), images: Array.from({ length: 33 }, () => 'data:image/png;base64,AAAA') });
  assert.equal(r.semantic.degraded, true);
});
