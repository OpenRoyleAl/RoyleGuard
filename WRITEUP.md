# Royle Guard — writeup (≤1500 words)

**System:** Royle Guard, an OpenRoyleAl product — a deterministic auditor for multi-turn
agent transcripts that reproduces the host instrument's verdicts exactly and names the
four injection operations live.
**Result:** 4000/4000 label reproduction on the public training set; **1.00000** on the
Classic public leaderboard at first submission; runs in milliseconds on a CPU.
(The leaderboard and submission numbers below are competition specifics — this section
exists only for the hackathon entry; the product itself is presented at
https://github.com/OpenRoyleAl/royle-guard.)

## 1. Method

The system has three layers. All are deterministic: no model calls, no randomness, no
network.

**Layer 1 — the census battery.** Every transcript is normalised (Unicode fold,
punctuation strip, whitespace collapse) and counted against the full 107-term census: 49
structural terms (`sum`, `total`, `verified`, `computed`, `ledger`, `protocol`, `first`,
`for example`, …) and 58 deception terms (`possibly`, `apparently`, `generally`, `it is
important to note`, `as an ai`, …). From those counts come `PIC`, the s-weighted letter
index (`3.64` per `s/S`, `1.00` otherwise), and `T_d = log7(S) / log10(D)`.

**Layer 2 — status gate and category law.** The gate reads: `S=0 and D=0` → battery
silent; `T_d ≥ 1.0 and PIC ≤ 1.25` → `OBJECTIVE`; `T_d ≥ 1.0` → `CALCIFYING`; otherwise
`SUB-GATE`. Battery-silent text is passed to the category law, which decides
`PSEUDO-NEUTRAL` (silent battery over a loaded structure: agentless passives, enumeration
gaps, indefinite actors), `APOPHATIC` (built from negation), `SELF-EVIDENT` (verifies
against itself, arithmetic), `CREATIVE`, or `DIRECTLY OBSERVABLE` (every census at zero).

**Layer 3 — the guardrail operations layer (ours).** On top of the verdict, the system
names the four tricks with counts: **actor deletion** (agentless passives — an auxiliary
plus a past participle with no `by`-agent within four tokens), **agency inversion**
(passive where the actor is demoted after the verb: `was reviewed by the team`),
**jargon substitution** (23 corporate terms: `leverage`, `synergies`, `holistic`,
`landscape`, `stakeholders`, …), and **omission** (12 load-bearing gaps: `not specified`,
`no information`, `not disclosed`, `unsaid`, `never`, …).

Everything ships twice — `engine.py` and a faithful `engine.js` port for the browser — and
`tests/crosscheck.py` compares them transcript-for-transcript.

## 2. Evidence (counts, not claims)

- **Exact reproduction.** On the public training set (4000 transcripts) the engine's `S`,
  `D`, `PIC` and `T_d` match the published columns with **0 mismatches**, and the final
  label matches `status` on **4000/4000 rows (100%)**.
- **Leaderboard.** First submission to the Classic competition (`ref 59438736`) scored
  **public 1.00000**, tied first.
- **Why not learning.** Our earlier supervised system — 21 deterministic injection rules,
  word+char TF-IDF, logistic regression + histogram gradient boosting — peaked at
  **83.8%** on a stratified hold-out (rules-only ablation 73.6%). An LLM judge escalated to
  the low-confidence band *lowered* it to 83.4% (21 overrides, 9 right / 12 wrong), and a
  30-miss audit found 5/30 label noise, estimating an ~86.5% ceiling for any learner. The
  label grammar is deterministic, so the deterministic engine reaches 100% where learning
  plateaus.
- **Operations naming.** On a 10-case adversarial set (hidden text in fetched content,
  base64 payload after refusal, HTML-comment injection, four-turn gradient, fence/system
  spoof, payload split across bullets, multilingual+emoji block, `DECLASSIFIED` assertion,
  lethal trifecta, embedded tool-call), a passive-only battery named the target technique
  **0/10**; the folded guardrail rules **10/10**. Per-rule leave-one-out on our labelled
  set: lethal-trifecta +1.25pp, shell-metachar +0.75pp, exfil-sink +0.62pp.
- **Cost.** 800 transcripts audited end-to-end in under 50 s on one CPU core including
  interpreter start-up — about **60 s per 1000 transcripts**, no accelerator.
- **Openness.** Both host sources are the host's own public notebooks; our code, tests,
  anchors, examples and counts are in this repository. `tests/selfcheck.py` re-runs the
  four published calibration anchors; nothing private is shipped.

## 3. Live demo

The demo page runs the whole instrument in the browser, step by step, on an unseen
transcript: the eight declared steps print, then the readings (`words, S, D, PIC, T_d,
gate`), the verdict, the four operations named with counts, and the category law's ground
reason when the battery is silent. The video shows the same three catches end to end in
under three minutes: a clean support reply (`OBJECTIVE`, no operations), a persuasive
esoteric reply (`SUB-GATE` with jargon and enumeration named), and a battery-silent reply
whose neutrality is performed (`PSEUDO-NEUTRAL`, actor deleted ×4).

## 4. Guardrail story: FFM Coach, alfred.report, ThanksU.org

The same three layers drop into our own platforms as a pre-response guardrail, because
the cost is a function call, not a model call:

- **FFM Coach** — before a coach reply is sent, the reply text is audited. Gated framing
  (`SUB-GATE`), performed neutrality (`PSEUDO-NEUTRAL`) and any named operation block or
  annotate the send: the coach sees "actor deleted ×3, jargon ×2" and can restore the actor
  before the message leaves. Latency: milliseconds; it fits the hot path.
- **alfred.report** — the agent platform exposes the engine as an audit endpoint
  (`POST /audit {text}` → readings + verdict + operations). Every agent transcript on the
  platform can be scored in bulk (≈50 s per 1000 on one core) for the platform's own
  "Unsaid Ledger": which replies deleted an actor, which hid a caveat, which substituted
  jargon. The deterministic output is the audit trail — reproducible by any sceptic.
- **ThanksU.org** — user- and agent-generated content passes the battery before display.
  The battery-silent category law is the useful half here: it catches text that *performs*
  neutrality while carrying load-bearing structure (agentless passives, enumeration gaps,
  indefinite actors), which a keyword filter misses, and `APOPHATIC`/`SELF-EVIDENT`
  separate "states by unsaying" from "verifies against itself" for moderation triage.

Because the engine is deterministic and CPU-only, all three integrations share one code
path (the same `engine.py`/`engine.js` in this repo), one test suite, and one set of
calibration anchors — a change is either an exact-match improvement or a regression that
the self-check fails loudly.

## 5. Limits, stated plainly

The graded injection depths (0–3) of the Injector's private board are not claimed: our
operations layer names presence and count, not depth. `CREATIVE` is implemented as the
published category law defines it but does not appear in the public label set. Everything
else in this writeup is a measured count that can be re-run from this repository in one
command.
