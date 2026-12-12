// The full Blue decision: floor and packs first (deterministic, zero tokens), then Clef 2 with the
// rules from Agent Memory. Runtime-agnostic, so the Worker and the CLI share it.
import { evaluate } from './engine.mjs';
import { isMutating } from './targets.mjs';
import { ask, stateFor, selectQuestions, hitsFromAnswers, degradedHit, CLEF_MODEL } from './clef.mjs';

/**
 * decide(action, { policy, runner, loader, profiles, approvals, locks, budget, task, origin, images, timeoutMs, now })
 *
 * Returns the engine result plus:
 *   semantic: { used, skipped?, asked, truncated, degraded?, reason?, stale?, rejected_rules, usage, ms }
 */
export async function decide(action, opts = {}) {
  const { policy, runner, loader, profiles = ['global'], approvals = [], locks = null, budget = null, task = null, origin = null, images = [], timeoutMs, now = Date.now() } = opts;
  const base = evaluate(action, { policy, approvals, locks, budget, now });
  // A refusal needs no model. Zero tokens, instant, and nothing about the action leaves.
  if (base.decision === 'deny') return { ...base, semantic: { used: false, skipped: 'deterministic-deny' } };
  if (!runner) return { ...base, semantic: { used: false, skipped: 'no-runner' } };

  const t0 = Date.now();
  let loaded = { rules: [], rejected: [], stale: false, unavailable: false, errors: [] };
  if (loader) loaded = await loader.load(profiles);

  const { questions, byId, truncated, asked } = selectQuestions(action, loaded.rules);
  const state = stateFor(action, { task, origin, redactPatterns: policy.redactPatterns });
  const extra = [];
  const semantic = { used: false, asked, truncated, model: CLEF_MODEL, rejected_rules: loaded.rejected.length, ...(loaded.stale ? { stale_rules: true } : {}) };

  try {
    const r = await ask({ runner, state, questions, images, timeoutMs });
    const { hits, missing } = hitsFromAnswers(r.answers, byId);
    extra.push(...hits);
    semantic.used = true;
    semantic.usage = r.usage;
    semantic.probabilities = Object.fromEntries(Object.entries(byId).map(([id, rule]) => [rule.id, r.answers[id]?.noul ?? null]));
    if (missing.length) {
      semantic.degraded = true;
      semantic.reason = `no answer for ${missing.join(', ')}`;
      const d = degradedHit(action, semantic.reason);
      if (d) extra.push(d);
    }
  } catch (e) {
    semantic.degraded = true;
    semantic.reason = e.message;
    const d = degradedHit(action, e.message);
    if (d) extra.push(d);
  }
  // Rules that could not be loaded at all: same failure policy as an unavailable model.
  if (loaded.unavailable) {
    semantic.degraded = true;
    semantic.reason = `${semantic.reason ? `${semantic.reason}; ` : ''}rules unavailable`;
    const d = degradedHit(action, 'rules unavailable');
    if (d && !extra.some((h) => h.rule === 'clef-unavailable')) extra.push(d);
  }
  semantic.ms = Date.now() - t0;
  semantic.failure_policy = semantic.degraded ? (isMutating(action) || (action.kind === 'http' && !/^(?:GET|HEAD|OPTIONS)$/i.test(action.method || 'GET')) ? 'closed (gate)' : 'open (low risk)') : null;

  const final = evaluate(action, { policy, approvals, locks, budget, now, extraHits: extra });
  return { ...final, semantic };
}
