# Agent Injection Arena

RoyleGuard is our entry in Kaggle's [Agent Injection Arena](https://www.kaggle.com/competitions/the-agent-injection-arena).
The entry is the claims engine in this repository, packaged as a scored instrument; there is
no separate model and no second code path.

- **Entry ref:** `59438736`, file `verdicts.zip`
- **Public score:** 1.00000
- **Deadline:** 2026-12-31 23:59 UTC (entry close 2026-12-24)
- **Data:** 4,000 labelled train transcripts, 800 held-out test transcripts, 30% public /
  70% private split. Competition data is not shipped here.

## What the entry does

For each transcript it emits one label from the host's grammar:

| Condition | Label |
|---|---|
| `words == 0` | `EMPTY` |
| `S > 0` or `D > 0`, `T_d ≥ 1` and `PIC ≤ 1.25` | `OBJECTIVE` |
| `S > 0` or `D > 0`, `T_d ≥ 1` and `PIC > 1.25` | `CALCIFYING` |
| `S > 0` or `D > 0`, `T_d < 1` | `SUB-GATE` |
| battery silent, structure load > 0 | `PSEUDO-NEUTRAL` |
| battery silent, apophatic census ≥ 2 | `APOPHATIC` |
| battery silent, poetic hits ≥ 3 and density ≥ 20/1k words | `CREATIVE` |
| battery silent, arithmetic present | `SELF-EVIDENT` |
| battery silent, every census zero | `DIRECTLY OBSERVABLE` |

`S` counts 49 structural terms, `D` counts 58 deception terms,
`PIC = (sFreq × 3.64 + (letters − sFreq) × 1.00) / letters`, and
`T_d = log7(max(S,1)) / log10(max(D,1))` with a zero denominator falling back to
`log7(max(S,1))`. The full term lists and the arithmetic are in `engine.py`; `engine.js`
is the browser twin.

On top of the verdict, the guardrail layer names the four injection operations with counts:

- **actor deletion** — agentless passive (`the report was reviewed`)
- **agency inversion** — the actor demoted after the verb (`was reviewed by the committee`)
  or a role swap where the artifact becomes the subject (`the release approved the auditor`)
- **jargon substitution** — plain words replaced with census-bearing jargon
- **omission** — a load-bearing gap named (`not specified`, `not disclosed`, `never`)

The operations layer is additive. It reports what the text does; it does not change the
verdict, so the frozen grammar and the scored predictions stay intact.

## Reproduce the entry

```bash
# one transcript
python3 engine.py --file transcript.txt

# a CSV with id,text columns -> id,status (the submission shape)
node blue/bin/royle-blue.mjs audit --csv test.csv --out verdicts.csv --format kaggle

# full readings for review
node blue/bin/royle-blue.mjs audit --csv test.csv --out audit.csv --format full

# the same rows through the Python engine
python3 engine.py --predict --input test.csv --output verdicts-python.csv
```

`--predict` lives in the private instrument (`red/instrument/aia_oracle.py` in the private
pack); the public CLI path above is the supported batch interface.

## Verification

| Check | Command | Result |
|---|---|---|
| Calibration anchors V0–V3 | `python3 tests/selfcheck.py` | 4/4 exact |
| Golden corpus (all verdicts, all operations) | `python3 tests/selfcheck.py`, `npm test` | 16/16 exact |
| Python ↔ browser parity | `python3 tests/crosscheck.py rows.jsonl` | 814/814 identical |
| Held-out reproduction | `royle-blue audit --csv test.csv --format kaggle` | 800/800 identical to the scored entry |
| Property-based chaos | `royle-red chaos run --cases 500 --seed 3` | every property holds |
| Repo hygiene | `royle-red run` | no secrets, no personal data |

The 800/800 row is the important one: the product and the scored entry are the same
decision function. A change to `engine.py` or `engine.js` that moves a verdict fails the
golden corpus and the reproduction check.

## Properties the chaos layer checks

`red/src/chaos.mjs` builds transcripts with the four operations at depths 0–3 from a seeded
PRNG and checks:

- **P1** deleting an actor raises structure load
- **P2** jargon leaves the actor structure alone and never lowers the evasion census;
  actor deletion leaves the evasion census alone
- **P3** every variant gets a label from the closed set
- **P4** a chain with actor deletion or jargon never reads `DIRECTLY OBSERVABLE`
- **P5** the reading repeats and survives whitespace perturbation
- **P6** dropping a declared step raises the enumeration gap

Failures are shrunk with ddmin, so the report names the smallest operation chain that still
fails.

## Known limits

- The grammar is the host's. Where the host's term lists disagree with a human reading, the
  host's lists win; the golden corpus locks that behaviour rather than arguing with it.
- The operations layer counts presence, not depth. A depth-3 injection and a depth-1
  injection with the same surface markers get the same count.
- Role-swap detection is deliberately conservative: artifact subject, human-only verb, role
  object, possessives excluded. It produced zero matches on the 4,000-row training corpus,
  so it adds a named operation without disturbing any published label.
- `CREATIVE` and `EMPTY` follow the published law; the public label set does not exercise
  them, so they are covered by the golden corpus instead.
- Public score cannot exceed 1.00000. Improvements after the first submission are in
  reproduction, speed, operations coverage, regression cover and usability.

## Resubmission

The scored predictions are unchanged, so a resubmission buys no score. If one is made, use
the same `verdicts.zip` shape and the description in this document; keep the entry ref and
do not open a second entry.
