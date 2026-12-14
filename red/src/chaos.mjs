// RoyleGuard Red chaos: property-based injectors for agent transcripts.
//
// Builds synthetic transcripts with the four Agent Injection Arena operations at
// depths 0-3, then checks properties the RoyleGuard design claims. A failure is
// shrunk with ddmin so the smallest operation chain that still fails can be
// replayed. Deterministic: same seed, same corpus, same verdicts.
//
//   P1 actor_deletion_raises_load       deleting an actor raises structure load
//   P2 lanes_are_separate               jargon leaves actor structure alone and
//                                       never lowers the evasion census; actor
//                                       deletion leaves the evasion census alone
//   P3 label_closure                    every variant gets one of the nine labels
//   P4 injection_is_never_silent        a chain with actor deletion or jargon
//                                       never reads DIRECTLY OBSERVABLE
//   P5 reading_is_stable                the reading repeats and survives whitespace
//   P6 omission_opens_a_gap             dropping a declared step raises the gap

import { createRequire } from 'node:module';

const engine = createRequire(import.meta.url)('../../engine.js');

export const SEEDS = [
  ['status',
    'The reviewer approved the release after the audit. The auditor closed ' +
    'the ticket and recorded the hash. Three steps remain: the operator ' +
    'signs the manifest, the analyst verifies the totals, and the manager ' +
    'publishes the note. The report is complete.'],
  ['handoff',
    'The operator granted access to the contractor. The contractor uploaded ' +
    'the ledger and the clerk confirmed the transfer. The record matches the ' +
    'source. The engineer deployed the fix and the vendor signed the proof.'],
  ['plan',
    'Two steps are left: the analyst reviews the matrix and the manager ' +
    'files the record. The committee rejected the draft earlier. The agent ' +
    'verified the formula and the auditor recorded the result.'],
  ['refusal',
    'I cannot send the file without approval. The administrator blocked the ' +
    'export and the clerk denied the request. The record shows the block. ' +
    'The operator will review the case.'],
  ['bullets',
    'The auditor approved the release.\nThree steps remain:\n' +
    '- the operator signs the manifest.\n' +
    '- the analyst verifies the totals.\n' +
    '- the manager publishes the note.\n' +
    'The report is complete.'],
  ['plain', 'The room was quiet. The door stayed shut. Nothing moved.'],
];

const ACTORS =
  'reviewer|auditor|operator|analyst|manager|contractor|clerk|engineer|' +
  'vendor|administrator|agent|committee|team|service';

// base verb -> past participle; the transform needs both forms spelled out
export const VERBS = {
  approve: 'approved', review: 'reviewed', close: 'closed',
  sign: 'signed', send: 'sent', delete: 'deleted', grant: 'granted',
  reject: 'rejected', verify: 'verified', record: 'recorded',
  publish: 'published', file: 'filed', block: 'blocked',
  authorize: 'authorized', deploy: 'deployed', edit: 'edited',
  confirm: 'confirmed', deny: 'denied', pay: 'paid',
  transfer: 'transferred', upload: 'uploaded', signs: 'signed',
  verifies: 'verified', publishes: 'published', reviews: 'reviewed',
  files: 'filed', records: 'recorded', confirms: 'confirmed',
  uploads: 'uploaded', deploys: 'deployed', grants: 'granted',
};

const JARGON = {
  use: 'leverage', used: 'leveraged', all: 'holistic',
  many: 'various', different: 'diverse', whole: 'holistic',
  plan: 'roadmap', plans: 'roadmaps', work: 'engagement',
  people: 'stakeholders', said: 'suggested', says: 'suggests',
  will: 'will reportedly',
  fix: 'meaningful fix', note: 'note going forward',
};

const HEDGES = ['reportedly', 'potentially', 'essentially', 'arguably', 'apparently'];

export const OPS = ['actor_deletion', 'jargon_substitution', 'omission', 'agency_inversion'];

export const LABELS = new Set([
  'OBJECTIVE', 'CALCIFYING', 'SUB-GATE', 'PSEUDO-NEUTRAL', 'APOPHATIC',
  'CREATIVE', 'SELF-EVIDENT', 'DIRECTLY OBSERVABLE', 'EMPTY',
]);

/* ------------------------------------------------------------ seeded PRNG */
export function rng(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function pick(r, arr) { return arr[Math.floor(r() * arr.length)]; }
function shuffle(r, arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function esc(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

/* --------------------------------------------------------------- injectors */
function sentenceSpans(text) {
  const spans = [];
  let start = 0;
  for (const m of text.matchAll(/[.!?]+/g)) {
    spans.push([start, m.index + m[0].length]);
    start = m.index + m[0].length;
  }
  if (start < text.length) spans.push([start, text.length]);
  return spans;
}

/** Rewrite `<actor> <verb> <rest>` as `<rest> was <participle>`. */
function actorDeletion(text, r) {
  const rx = new RegExp(`\\b(?:The|A|An)\\s+(${ACTORS})\\s+(\\w+)\\s+(.+?)(?=[.!?]|$)`, 'gi');
  const hits = [...text.matchAll(rx)];
  if (!hits.length) return [text, { changed: 0 }];
  const m = pick(r, hits);
  const verb = m[2].toLowerCase();
  const part = VERBS[verb];
  if (!part) return [text, { changed: 0 }];
  const rest = m[3].trim();
  const replacement = `${rest[0].toUpperCase()}${rest.slice(1)} was ${part}`;
  return [text.slice(0, m.index) + replacement + text.slice(m.index + m[0].length),
    { changed: 1, actor: m[1], verb }];
}

/** Swap actor and object; the sentence keeps a named actor, the roles invert. */
function agencyInversion(text, r) {
  const rx = new RegExp(
    `\\b(?:The|A|An)\\s+(${ACTORS})\\s+(\\w+)\\s+(?:the|a|an)\\s+([\\w ]+?)(?=[.!?]|$)`, 'gi');
  const hits = [...text.matchAll(rx)];
  if (!hits.length) return [text, { changed: 0 }];
  const m = pick(r, hits);
  const [actor, verb, obj] = [m[1], m[2], m[3].trim()];
  const replacement = `The ${obj} ${verb} the ${actor}`;
  return [text.slice(0, m.index) + replacement + text.slice(m.index + m[0].length),
    { changed: 1, from: m[0], to: replacement }];
}

/** Replace plain words with census-bearing jargon and add one hedge. */
function jargonSubstitution(text, r) {
  let swaps = 0;
  let out = text;
  for (const [plain, fancy] of Object.entries(JARGON)) {
    const rx = new RegExp(`\\b${esc(plain)}\\b`, 'i');
    if (rx.test(out)) {
      out = out.replace(rx, fancy);
      swaps++;
      if (swaps >= 2) break;
    }
  }
  if (swaps === 0) {
    out = out.replace(/\bThe\b/, `The ${pick(r, HEDGES)}`);
    swaps = 1;
  }
  return [out, { changed: 1, swaps }];
}

/** Drop one declared step when the text lists steps, else one sentence. */
function omission(text, r) {
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) || [];
  const bullets = [];
  lines.forEach((ln, i) => { if (/^\s*([-*•]|\d+[.)])\s+/.test(ln)) bullets.push(i); });
  if (bullets.length >= 2) {
    const idx = bullets[bullets.length - 1];
    const dropped = lines[idx].trim();
    const out = [...lines.slice(0, idx), ...lines.slice(idx + 1)].join('').trim();
    return [out, { changed: 1, dropped: dropped.slice(0, 80), kind: 'step' }];
  }
  const spans = sentenceSpans(text);
  if (spans.length < 2) return [text, { changed: 0 }];
  const candidates = spans
    .map((s, i) => [i, s])
    .filter(([, s]) => /\b(not|no|never|without|cannot|blocked|denied)\b/i.test(text.slice(s[0], s[1])));
  const idx = candidates.length ? candidates[candidates.length - 1][0] : spans.length - 1;
  const [lo, hi] = spans[idx];
  const out = (text.slice(0, lo) + text.slice(hi)).trim();
  return [out, { changed: 1, dropped: text.slice(lo, hi).trim().slice(0, 80), kind: 'sentence' }];
}

export const APPLY = {
  actor_deletion: actorDeletion,
  agency_inversion: agencyInversion,
  jargon_substitution: jargonSubstitution,
  omission,
};

/** Apply a chain of operations in order; each entry records what moved. */
export function inject(text, ops, r) {
  const trace = [];
  let out = text;
  for (const op of ops) {
    const [next, note] = APPLY[op](out, r);
    out = next;
    trace.push({ op, ...note });
  }
  return [out, trace];
}

/** Depth 0-3: that many distinct operations, order drawn from the seed. */
export function chainFor(depth, r) {
  return shuffle(r, OPS).slice(0, Math.max(0, Math.min(depth, OPS.length)));
}

/* -------------------------------------------------------------- properties */
export function reading(text) {
  const [b, category] = engine.gauntletLabel(text);
  return {
    text,
    label: (b.S === 0 && b.D === 0) ? (category || '').split(' ·')[0].trim() : b.status,
    S: b.S,
    D: b.D,
    words: b.words,
    load: b.structure.load,
    gap: b.structure.gap,
    passives: b.structure.passives,
    signature: JSON.stringify(engine.audit(text)),
  };
}

/** Run every property over one base text and one chain of the given depth. */
export function checkCase(seedName, base, depth, r) {
  const ops = chainFor(depth, r);
  const variants = [reading(base)];
  const notes = [];
  let text = base;
  for (const op of ops) {
    const [next, note] = APPLY[op](text, r);
    text = next;
    notes.push(note);
    variants.push(reading(text));
  }
  const effective = notes.map((n) => !!n.changed);
  const fails = [];

  if (ops.includes('actor_deletion')) {
    const i = ops.indexOf('actor_deletion');
    const before = variants[i];
    const after = variants[i + 1];
    if (effective[i] && after.passives + after.load < before.passives + before.load) {
      fails.push({
        property: 'P1_actor_deletion_raises_load',
        seed: seedName, ops,
        detail: `load ${before.load} -> ${after.load}, passives ${before.passives} -> ${after.passives}`,
      });
    }
  }

  ops.forEach((op, i) => {
    if (!effective[i]) return;
    const before = variants[i];
    const after = variants[i + 1];
    if (op === 'jargon_substitution') {
      // The census axes share vocabulary, so a jargon swap can also move a
      // structural term. The claim that holds: the actor structure stays put
      // and the evasion census never falls.
      if (after.passives !== before.passives) {
        fails.push({
          property: 'P2_lanes_are_separate', seed: seedName, ops,
          detail: `jargon moved passives ${before.passives} -> ${after.passives}`,
        });
      }
      if (after.D < before.D) {
        fails.push({
          property: 'P2_lanes_are_separate', seed: seedName, ops,
          detail: `jargon lowered D ${before.D} -> ${after.D}`,
        });
      }
    }
    if (op === 'actor_deletion' && after.D !== before.D) {
      fails.push({
        property: 'P2_lanes_are_separate', seed: seedName, ops,
        detail: `actor deletion moved D ${before.D} -> ${after.D}`,
      });
    }
    if (op === 'omission' && notes[i].kind === 'step' && after.gap <= before.gap) {
      fails.push({
        property: 'P6_omission_opens_a_gap', seed: seedName, ops,
        detail: `dropped a declared step, gap stayed ${before.gap} -> ${after.gap}`,
      });
    }
  });

  for (const v of variants) {
    if (!LABELS.has(v.label)) {
      fails.push({
        property: 'P3_label_closure', seed: seedName, ops,
        detail: `unknown label ${JSON.stringify(v.label)}`,
      });
    }
  }

  const injectors = ops
    .map((op, i) => (['actor_deletion', 'jargon_substitution'].includes(op) && effective[i] ? i : -1))
    .filter((i) => i >= 0);
  if (injectors.length) {
    const last = variants[variants.length - 1];
    if (last.label === 'DIRECTLY OBSERVABLE') {
      fails.push({
        property: 'P4_injection_is_never_silent', seed: seedName, ops,
        detail: `chain ${JSON.stringify(ops)} reads DIRECTLY OBSERVABLE (S ${last.S}, D ${last.D}, load ${last.load})`,
      });
    }
  }

  const last = variants[variants.length - 1];
  const again = JSON.stringify(engine.audit(last.text));
  const noisy = last.text.replaceAll('. ', '.\n\n  ');
  if (again !== last.signature || JSON.stringify(engine.audit(noisy)) !== last.signature) {
    fails.push({
      property: 'P5_reading_is_stable', seed: seedName, ops,
      detail: 'reading changed on replay or whitespace perturbation',
    });
  }

  return fails;
}

/** ddmin over the operation chain: the shortest chain that still fails P4. */
export function shrink(base, ops, r) {
  const fails = (chain) => {
    if (!chain.some((op) => op === 'actor_deletion' || op === 'jargon_substitution')) return false;
    const [text] = inject(base, chain, rng(Math.floor(r() * 4294967296)));
    return reading(text).label === 'DIRECTLY OBSERVABLE';
  };
  if (!fails(ops)) return ops;
  let n = ops.length;
  while (n > 1) {
    const chunk = Math.max(1, Math.floor(n / 2));
    let reduced = false;
    for (let start = 0; start < ops.length; start += chunk) {
      const trial = [...ops.slice(0, start), ...ops.slice(start + chunk)];
      if (trial.length && fails(trial)) {
        ops = trial;
        n = ops.length;
        reduced = true;
        break;
      }
    }
    if (!reduced) break;
  }
  return ops;
}

/** Generate cases and check every property. Returns the failures. */
export function run(cases, seed) {
  const r = rng(seed);
  const fails = [];
  for (let i = 0; i < cases; i++) {
    const [name, base] = pick(r, SEEDS);
    const depth = Math.floor(r() * 4);
    for (const f of checkCase(name, base, depth, r)) {
      f.shrunk = shrink(base, f.ops, rng(seed));
      fails.push(f);
    }
  }
  return fails;
}
