# Clef 2 and Agent Memory

Royle Guard's semantic layer. Everything here is optional and additive: without it Blue is the same deterministic gate.

## Why a model at all

Patterns catch what you can write a regex for. They miss "this tool call emails a customer", "this command came from a
web page, not from the user's task", "this touches client X's data from org Y". Clef 2 answers those as typed questions
and returns a probability for each, in one call (up to 64 questions, up to 32 images, no output tokens billed).

Probabilities are estimates, not guarantees. So the model never decides alone:

| Layer | Decides | Can the model override it? |
|---|---|---|
| Floor (10 rules in code) | catastrophic, irreversible actions | No. Hard deny, no approval unlocks it, the model is not asked. |
| Packs (JSON) | known patterns | No. |
| Clef 2 + memory rules | semantic judgement | It can only add a gate or deny. It can never turn a refusal into an allow. |

## Failure policy

If Clef 2, the AI binding or Agent Memory is slow or down: reads and other low-risk actions **fail open**; anything that
changes something (commits, deploys, writes, POSTs, resource changes) **gates for review** (scope `review`). The floor
and packs are unaffected. Timeouts default to 2.5 s.

## Rules in Agent Memory

A rule is one memory in session `rules` whose content is:

```
ROYLE-RULE {"id":"prod-db","ask":"Does the action touch the production database?","effect":"gate","scope":"prod-data","threshold":0.8,"token":false}
```

`ask` is put to Clef 2 as a yes/no question about the action. `effect` is `gate` or `deny`. `threshold` is 0.5 to 0.99.
`token: true` means a signed token is required to approve. `kinds` limits it to `shell`, `tool`, `http` or `text`.
`priority` decides which rules are asked first when more than 64 questions would apply.

Rules live in **profiles** (`global`, an organisation, a client, a project). A caller names the profiles that apply;
profiles do not cross. `royle-blue rules list|add|import --profile P` manages them. Rules are listed and read exactly
(not `recall()`, which returns a model-written summary) and cached briefly, with the last good copy served if memory is
unreachable.

## Where it runs

* **Worker** (`worker/`, guard.openroyleal.com `/api/*`): `POST /api/blue/check`, `/api/blue/redact`, `/api/red/grade`,
  `GET|POST /api/rules`, `GET /api/health`. Bearer token required except health. The Worker is advisory and never accepts
  approvals, so a caller cannot approve itself.
* **CLI** (`royle-blue decide`): same decision from a terminal or hook, using the Workers AI REST API and a memory
  namespace in your own account (`ROYLE_MEMORY_NAMESPACE`, default `royle-guard`).

## Red

`royle-red run --mode clef` runs `semantic-case` scenarios (labelled actions, expected decision) and `clef-grade`
scenarios (a rubric of yes/no questions about an output). Grading fails closed: no grader, a timeout or a missing answer
is not a pass, and every grading call carries a canary question that flags output addressed to the grader.
Deterministic scenarios stay the ground truth; Clef 2 grades the fuzzy ones.
