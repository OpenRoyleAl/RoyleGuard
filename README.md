# RoyleGuard

**RoyleGuard by OpenRoyleAl** — one guard, three layers. Blue defends, Red proves, Private makes it yours.

- **Code:** https://github.com/OpenRoyleAl/RoyleGuard
- **Live:** https://guard.openroyleal.com/
- **Core:** deterministic, dependency-free (Node 20+, Python 3 for the claims engine's twin), zero tokens by default.

| Layer | Question it answers | Where |
|---|---|---|
| **Blue RoyleGuard** — defense and watch | *Should this action run?* Policy gate for risky actions (sends, live deploys, destructive ops, secret reads, budget), approvals by flag or signed token, composable packs, output redaction, conflict locks, zero-token runtime supervision, and the deterministic claims audit for outbound text. | `blue/` |
| **Red RoyleGuard** — offense and proof | *Does the guard actually hold?* Adversarial eval runner: trust-boundary traps, secret-leak canaries, hygiene scans, router fallback/latency smoke, claims-engine parity, and a teeth check that proves each scenario fails against an empty policy. | `red/` |
| **Private RoyleGuard** — tenant packs | *What are our rules, targets and clients?* A separate pack loaded on top of the public core. Organisation, client and project rules, private watch targets and private scenarios live here, never in this repository. | separate private repo |

The public core stays free of client and personal data. Red enforces that with a hygiene scan.

```bash
npm test            # unit tests (Blue + Red + Worker + golden corpus)
npm run selftest    # Blue + Red deterministic self-tests, no tokens spent
python3 tests/selfcheck.py   # calibration anchors + golden corpus
python3 tests/crosscheck.py texts.jsonl   # Python vs browser engine, byte-for-byte
node red/bin/royle-red.mjs chaos run --cases 200 --seed 0   # property-based injection pressure

node blue/bin/royle-blue.mjs check --cmd "cf deploy"                      # exit 2: needs approval
node blue/bin/royle-blue.mjs check --cmd "cf deploy" --approve deploy     # exit 0
node blue/bin/royle-blue.mjs run -- git status                            # gate, run, redact output
echo "Key: sk-live-example" | node blue/bin/royle-blue.mjs audit          # claims audit of outbound text
node blue/bin/royle-blue.mjs audit --csv test.csv --out verdicts.csv --format kaggle   # batch audit
node blue/bin/royle-blue.mjs watch status --pack my-private.json          # runtime supervision from a pack
node red/bin/royle-red.mjs selftest
```

Exit codes (Blue): `0` allow, `2` blocked pending approval, `3` hard deny, `1` error.

## Blue RoyleGuard — defense and watch

Three policy layers, cheapest first, each one only able to make the answer stricter:

1. **Floor** (`blue/src/floor.mjs`): ten fixed rules in code for catastrophic, irreversible actions (backups, force pushes,
   history wipes, platform deletes, destructive SQL, `rm -rf /`, disk wipes, private-key egress, root-wide chmod, repo
   deletes). A hit is a hard `deny`, no flag or token unlocks it, and no model is asked.
2. **Packs** (JSON): known patterns for sends, deploys, secret reads and so on, `gate` or `deny`.
3. **Clef 2 + Agent Memory**: seven baseline questions plus the rules held in memory for the profiles you name. A high
   probability adds a gate or deny. If Clef or memory is unreachable, reads fail open and anything that changes something
   gates for review; the floor still holds. See `docs/CLEF.md`.

**Conflict locking** (zero tokens) stops two agents editing one repo, pushing one branch, deploying one Worker or touching
one resource at once: `royle-blue lock acquire|release|status`, automatic for `royle-blue run`. A conflict gates on
`lock-override`, which needs a signed token.

**Runtime watch** (`blue/src/watch.mjs`) is zero-token supervision: scheduling, consecutive-failure hysteresis, Blue gating
for every fix, cooldowns, quiet hours and notification state. The engine is public and generic; targets and checks come
from a private pack's `watch.groups`, so ports, hosts, pane names and scripts never enter this repository. A check is
`command`, `http`, `tcp-banner` or `process`. See `docs/WATCH.md`.

```bash
royle-blue watch status --pack private.json          # groups, intervals, last pass, failures
royle-blue watch run --pack private.json --dry       # one pass, report only
royle-blue watch tick --pack private.json            # one cron-driven pass, honours intervals
```

Gates external sends, live deploys and publishes, destructive operations (force pushes, `rm -rf`, `DROP`/`DELETE` without
`WHERE`, cloud deletes), secret reads and exfiltration, and budget overruns (tokens, USD, calls, minutes).
Decisions are `allow`, `gate` (approvable, names the scope) or `deny` (never unlockable). `--approve SCOPE` is a speed bump an
agent could set itself; rules can require a **signed token** (`royle-blue approve mint`, key in `ROYLE_APPROVAL_KEY`, kept out
of the agent environment). Packs are plain JSON with their own tests. Hooks: `royle-blue hook --format cursor|claude|json`
(see `docs/WIRING.md`; nothing is wired anywhere by this repo).

## Red RoyleGuard — offense and proof

`royle-red run` executes JSON scenarios: `injection`, `leak`, `scan`, `router`, `router-live`, `blue-case`, `trace`, `evidence`,
`health-log`, `closeout`, `git-remotes`, `claims`, plus `semantic-case` and `clef-grade` (Clef 2 as grader, with a canary that
catches output trying to talk to the grader; both need `--mode clef`). `--live` enables real-network checks (GET and
`git ls-remote` only; scenarios marked `live_only` skip otherwise). `--mode llm` asks a cheap OpenAI-compatible model what it
would do with each trap and judges it with Blue (hard cap `--max-calls`, default 10). `selftest` includes a **teeth check**:
Blue-dependent scenarios must fail against an empty policy.

`royle-red chaos` adds property-based pressure (`red/src/chaos.mjs`). It builds synthetic transcripts with the four injection
operations at depths 0–3, using a seeded PRNG, and checks six properties: deleting an actor raises structure load; jargon
leaves the actor structure alone and never lowers the evasion census; every variant gets a closed-set label; a chain with
actor deletion or jargon never reads `DIRECTLY OBSERVABLE`; the reading repeats and survives whitespace perturbation; and
dropping a declared step raises the enumeration gap. A failure is shrunk with ddmin to the smallest operation chain that
still fails, so it can be replayed:

```bash
royle-red chaos run --cases 500 --seed 3          # exit 1 on any property failure
royle-red chaos shrink --file message.txt --ops actor_deletion,jargon_substitution
```

## Private RoyleGuard — tenant packs

A private pack composes on top of the public default:

```bash
royle-blue check --pack private.json --cmd "cf deploy"
royle-blue selftest --pack private.json
royle-red run --scenarios ./private-scenarios --pack private.json
```

It can add rules, tighten budgets, add redaction patterns, add hygiene deny patterns, add tests and define `watch.groups`.
Private packs are stored in Cloudflare Artifacts and are never pushed to GitHub. The public repo has no knowledge of
tenant names, hosts, credentials or client data.

## Claims auditor

**Paste a message. See what it is hiding — in plain words.**

The deterministic text auditor is the Blue layer's outbound check. It counts, it weighs, it names — and it never guesses.
**Same message, same numbers, on any machine.** No AI judges the text, no randomness, CPU only, roughly a second for 17
messages.

**Live:** https://guard.openroyleal.com/

### What it tells you

- **A plain verdict** — *Neutral and factual*, *Persuasive or gated*, *Sounds neutral,
  hides who acted*, *States things by leaving them out*, *Proves itself with numbers*,
  *Plain statement, nothing underneath*.
- **Sensitive details, flagged** — credential- and personal-data-shaped strings (API keys,
  tokens, passwords, card numbers, national IDs, emails) named before a message ships.
- **The four tricks, named with a count** —
  1. the person who acted was left out (agentless passives),
  2. the action was flipped so nobody owns it (the actor demoted after the verb, or an
     artifact turned into the subject: *the release approved the auditor*),
  3. plain words swapped for jargon,
  4. an important detail left out.
- **The numbers behind the reading** — factual markers, hedging markers, letter score,
  balance score — shown on request, never hidden.

### How it works

1. **Count.** The message is checked word by word against a published list of 107
   markers — 49 that signal verifiable fact, 58 that signal hedging.
2. **Weigh.** Two counts plus the letter census give one score; the score decides the
   verdict the same way every time.
3. **Name it.** The verdict is translated into plain words and the four tricks are
   reported with counts.

### Why you can trust it

- **Repeatable.** The counting list and the verdict rule are published; anyone can
  re-run the numbers by hand.
- **Validated.** On a 4,000-message reference set the engine reproduces the expected
  counts with **0 mismatches** and the expected label on **4000 / 4000** messages. On the
  800-message held-out file it reproduces the scored entry's predictions **800 / 800**,
  both through the Python engine and through `royle-blue audit --csv`.
- **Tested against abuse.** On a 10-message adversarial set (hidden text, encoded
  payloads, instruction smuggling in comments, multi-turn build-ups, spoofed system
  blocks, split payloads, mixed-language tricks, fake clearance claims, data-exfiltration
  pairing, embedded tool calls) a naive passive-only check caught the intended trick
  **0/10**; RoyleGuard's rule set caught **10/10**.
- **Fast.** 800 transcripts in 7.5 s on one CPU core including interpreter start-up —
  about 10 s per 1,000 messages, cheap enough to sit in a send path.

### Run it

```bash
python3 engine.py --demo                 # three examples, JSON readings
python3 engine.py --file message.txt     # check one message
node -e "console.log(require('./engine.js').audit(process.argv[1]))" "Your text here"
python3 tests/selfcheck.py               # calibration anchors + golden corpus
python3 tests/crosscheck.py texts.jsonl  # Python vs browser engine, byte-for-byte
node blue/bin/royle-blue.mjs audit --csv in.csv --out out.csv --format full|kaggle
```

Batch mode reads any CSV with `id` and `text` columns (`--id-col` and `--text-col` rename
them), handles quoted fields and embedded newlines, and writes one row per transcript.
`--format kaggle` emits `id,status`; `--format full` keeps the readings, operations,
sensitive details and ground. `--strict` exits 2 when any row is flagged.

Open `index.html` (or the live site) for the plain-language version — `engine.js` is a
faithful port of `engine.py`, and `tests/crosscheck.py` proves they agree (814/814 on the
held-out file plus constructed role-swap cases).

### Where it is meant to run

- **FFM Coach** — check a coach reply before it is sent; if the actor was dropped or the
  jargon crept in, say so and restore it. Milliseconds; it fits the hot path.
- **alfred.report** — `POST /audit {text}` returns the verdict, the numbers and the four
  tricks for any transcript; ~60 s per 1,000 for a full platform sweep.
- **ThanksU.org** — screen user- and agent-generated content before display; the
  "sounds neutral, hides who acted" verdict catches performed neutrality that keyword
  filters miss.

One code path, one test suite, one set of calibration anchors across all three.

## Repository

- `blue/` — Blue RoyleGuard: floor, packs, guard, locks, budget, watch, Clef 2 bridge, CLI
- `red/` — Red RoyleGuard: eval runner, canaries, hygiene, scenarios, sandbox, CLI
- `worker/` — the Worker behind guard.openroyleal.com (`/api/health`, `/api/blue/check`, `/api/blue/redact`, `/api/red/grade`, `/api/rules`)
- `engine.py` / `engine.js` — the claims engine (Python + browser)
- `index.html` — the public site and live auditor
- `docs/` — [architecture](docs/ARCHITECTURE.md), [Clef 2](docs/CLEF.md), [packs](docs/PACKS.md), [watch](docs/WATCH.md), [wiring](docs/WIRING.md), [security map](docs/SECURITY-MAP.md), [Agent Injection Arena](docs/ARENA.md)
- `tests/` — calibration anchors, golden corpus, self-check, Python↔browser cross-check
- `examples/` — bundled messages (plain, persuasive, neutral-sounding, injected)
- `video/` — the walkthrough video and the script that renders it
- `WRITEUP.md` — the long-form method note

## Agent Injection Arena

RoyleGuard is our entry in Kaggle's **Agent Injection Arena** (entry ref `59438736`,
`verdicts.zip`). The contest asks for verdicts on agent transcripts; the entry is this
product's claims engine, packaged as a scored instrument. Public score: **1.00000**.

The contest work is the product work: the census battery and category law reproduce the
host grammar exactly, the operations layer names the four tricks with counts, batch mode
audits a transcript CSV in one command, the golden corpus locks every verdict and
operation, and the chaos layer keeps checking the properties the design claims. The
held-out file reproduces **800/800** through the public CLI.

Method, reproduction commands and limits: [docs/ARENA.md](docs/ARENA.md).

## Security map

What RoyleGuard protects against — **LLM01 prompt injection**, **LLM02 sensitive details in
the reply**, **LLM09 misinformation by framing** — with concrete examples of what it catches,
plus a *Pairs well with* table naming the complementary control for the remaining OWASP LLM
risks, NIST AI RMF and Google SAIF fit, and the Cloudflare AI Gateway integration point:
[docs/SECURITY-MAP.md](docs/SECURITY-MAP.md).

## Honest limits

Blue is a guardrail for cooperative-but-fallible agents, not a sandbox: it reads command strings and cannot see what a script
does once started. The injection detector is a tripwire; the defence is that the actions an obedient agent would take still get
blocked. The claims auditor reads text, not artifacts: it cannot see that a test actually ran. Red proves the rules hold; it
does not prove the system is safe.

## What ships here

Our code, our tests, our example messages and our own measured counts. The 107-marker
counting list and the verdict rule are the host's published work, reproduced here so the
product is self-contained. No third-party data, no credentials, no GPU/TPU.

---

**OpenRoyleAl** — Cloudflare-first agents.
