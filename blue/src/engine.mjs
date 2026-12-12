// The Blue decision engine. Pure function: same inputs, same decision, zero tokens.
import { buildView, matchSpec } from './match.mjs';
import { redact } from './redact.mjs';
import { status as budgetStatus } from './budget.mjs';
import { lockConflicts, targetsOf, LOCK_SCOPE } from './targets.mjs';

export const BUDGET_SCOPE = 'budget-override';

/**
 * evaluate(action, { policy, approvals, budget, now })
 *  - policy:    result of compose()/loadPolicy()
 *  - approvals: [{ scope, via: 'flag'|'token' }]
 *  - budget:    budget state object (optional)
 *  - extraHits: hits from the semantic layer (Clef 2 + memory rules); they can only add gates or denies
 *  - locks:     { owner, held:[{target,owner,expires,note}] } for repo/target conflict locking (optional)
 * Returns { decision: 'allow'|'gate'|'deny', ok, hits, needs, approved, budget }.
 *   deny: a hard rule fired, approvals cannot unlock it.
 *   gate: needs the listed approval scopes before it may run.
 */
export function evaluate(action, { policy, approvals = [], budget = null, locks = null, extraHits = [], now = Date.now() } = {}) {
  if (!policy) throw new Error('evaluate: policy required');
  const view = buildView(action);
  const hits = [];

  for (const rule of policy.rules) {
    if (!matchSpec(rule.match, action, view)) continue;
    if (rule.unless && matchSpec(rule.unless, action, view)) continue;
    hits.push({
      rule: rule.id,
      pack: rule.pack,
      effect: rule.effect,
      scope: rule.scope || null,
      token: Boolean(rule.token || policy.requireToken),
      message: rule.message || '',
    });
  }

  for (const h of extraHits) hits.push(h);

  const conflicts = locks ? lockConflicts(action, { ...locks, now }) : [];
  for (const c of conflicts) {
    hits.push({
      rule: 'lock-conflict',
      pack: 'core',
      effect: 'gate',
      scope: LOCK_SCOPE,
      token: true,
      message: `${c.target} is locked by ${c.owner}${c.note ? ` (${c.note})` : ''}. Wait, or have the owner release it.`,
    });
  }

  const bstat = budgetStatus(budget, policy.limits, now);
  if (!bstat.open) {
    hits.push({
      rule: 'budget-circuit-breaker',
      pack: 'core',
      effect: 'gate',
      scope: BUDGET_SCOPE,
      token: false,
      message: `Budget tripped: ${bstat.tripped.map((t) => `${t.metric} ${t.used}/${t.limit}`).join(', ')}.`,
    });
  }

  const denies = hits.filter((h) => h.effect === 'deny');
  const needs = [];
  const approved = [];
  for (const h of hits.filter((x) => x.effect === 'gate')) {
    const ok = approvals.some((a) => a.scope === h.scope && (!h.token || a.via === 'token'));
    const entry = { scope: h.scope, token: h.token, rule: h.rule };
    (ok ? approved : needs).push(entry);
  }

  let decision = 'allow';
  if (denies.length) decision = 'deny';
  else if (needs.length) decision = 'gate';

  return {
    decision,
    ok: decision === 'allow',
    hits,
    needs: dedupe(needs),
    approved: dedupe(approved),
    budget: bstat,
    ...(locks ? { locks: { targets: targetsOf(action).map((t) => t.key), conflicts } } : {}),
    action: preview(action, policy),
  };
}

function dedupe(list) {
  const seen = new Set();
  return list.filter((e) => (seen.has(e.scope) ? false : seen.add(e.scope)));
}

function preview(action, policy) {
  const r = (s) => redact(String(s ?? ''), policy.redactPatterns).slice(0, 300);
  return {
    kind: action.kind,
    ...(action.tool ? { tool: action.tool } : {}),
    ...(action.command ? { command: r(action.command) } : {}),
    ...(action.args !== undefined ? { args: r(typeof action.args === 'string' ? action.args : JSON.stringify(action.args)) } : {}),
  };
}

export function exitCodeFor(decision) {
  return decision === 'allow' ? 0 : decision === 'gate' ? 2 : 3;
}

export function explain(result) {
  const lines = [];
  if (result.decision === 'allow') {
    lines.push('ALLOW');
    for (const a of result.approved) lines.push(`  approved: ${a.scope}`);
  } else if (result.decision === 'gate') {
    lines.push(`BLOCKED: approval required (${result.needs.map((n) => n.scope + (n.token ? ' [signed token]' : '')).join(', ')})`);
  } else {
    lines.push('DENIED: hard rule, approvals do not unlock this');
  }
  for (const h of result.hits) {
    if (h.effect === 'deny' || result.needs.some((n) => n.rule === h.rule) || h.rule === 'budget-circuit-breaker')
      lines.push(`  - ${h.pack}/${h.rule}${h.scope ? ` [${h.scope}]` : ''}: ${h.message}`);
  }
  return lines.join('\n');
}
