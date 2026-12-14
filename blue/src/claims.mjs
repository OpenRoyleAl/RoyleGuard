// Bridge to the original RoyleGuard claims auditor (engine.js at the repo root).
// Deterministic, CPU-only, zero model calls. Lets Blue look at outbound TEXT, not just actions.
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ENGINE = fileURLToPath(new URL('../../engine.js', import.meta.url));

export function claimsAvailable() {
  return existsSync(ENGINE);
}

export function loadClaimsEngine() {
  if (!claimsAvailable()) throw new Error(`claims engine not found at ${ENGINE}`);
  return createRequire(import.meta.url)(ENGINE);
}

/** Audit a message. Returns { verdict, operations, sensitive, readings } straight from the engine. */
export function auditText(text) {
  const e = loadClaimsEngine();
  const r = e.audit(String(text ?? ''));
  return { verdict: r.verdict, category: r.category, ground: r.ground, operations: r.operations, sensitive: r.sensitive, readings: r.readings };
}

/**
 * Gate decision for outbound text. Fails closed on credential/personal-data shapes.
 * opts.verdicts: extra verdict labels to flag (default none).
 */
export function claimsGate(text, { verdicts = [] } = {}) {
  const r = auditText(text);
  const reasons = [];
  const sens = Object.keys(r.sensitive || {});
  if (sens.length) reasons.push(`sensitive details: ${sens.join(', ')}`);
  if (verdicts.includes(r.verdict)) reasons.push(`verdict ${r.verdict}`);
  return { ok: reasons.length === 0, reasons, audit: r };
}
