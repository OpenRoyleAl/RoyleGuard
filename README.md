# Royle Guard

Royle Guard is the OpenRoyleAl guard family. One repository, three layers. The floor, the packs, the locks and the claims
auditor are deterministic and dependency-free (Node 20+, Python 3 for the claims engine's twin) and spend no tokens. A
semantic layer on top asks **Clef 2** (`@cf/cloudflare/clef-2`, Workers AI) typed yes/no questions, with private, client and
project rules read from **Cloudflare Agent Memory** at check time (`docs/CLEF.md`).

| Layer | Question it answers | Where |
|---|---|---|
| **Claims** (the original Royle Guard) | *What is this message hiding?* Deterministic message auditor: plain verdict, four tricks named, sensitive details flagged. Live at guard.openroyleal.com. | `engine.js`, `engine.py`, `index.html`, `tests/`, `docs/SECURITY-MAP.md` |
| **Blue** (Royle Blue Guard) | *Should this action run?* Policy gate for risky actions (sends, live deploys, destructive ops, secret reads, budget), approvals by flag or signed token, composable packs, output redaction, hooks. Calls the claims engine for outbound text (`royle-blue audit`). | `blue/` |
| **Red** (Royle Red Guard) | *Does the guard actually hold?* Eval runner: trust-boundary traps, secret-leak canaries, hygiene scans, router fallback/latency smoke, claims-engine parity. Pluggable private scenario packs, optional capped LLM mode. | `red/` |

Organisation-specific rules live in a separate **private pack** loaded on top (`docs/PACKS.md`); this repository stays
free of client and personal data, and Red enforces that with a hygiene scan.

```bash
npm test            # unit tests (Blue + Red)
npm run selftest    # Blue + Red deterministic self-tests, no tokens spent
python3 tests/selfcheck.py   # claims engine calibration anchors

node blue/bin/royle-blue.mjs check --cmd "cf deploy"                      # exit 2: needs approval
node blue/bin/royle-blue.mjs check --cmd "cf deploy" --approve deploy     # exit 0
node blue/bin/royle-blue.mjs run -- git status                            # gate, run, redact output
echo "Key: sk-live-example" | node blue/bin/royle-blue.mjs audit          # claims audit of outbound text
node red/bin/royle-red.mjs selftest
```

Exit codes (Blue): `0` allow, `2` blocked pending approval, `3` hard deny, `1` error.

## Blue in short

Three layers, cheapest first, each one only able to make the answer stricter:

1. **Floor** (`blue/src/floor.mjs`): ten fixed rules in code for catastrophic, irreversible actions (backups, force pushes,
   history wipes, platform deletes, destructive SQL, `rm -rf /`, disk wipes, private-key egress, root-wide chmod, repo
   deletes). A hit is a hard `deny`, no flag or token unlocks it, and no model is asked.
2. **Packs** (JSON): known patterns for sends, deploys, secret reads and so on, `gate` or `deny`.
3. **Clef 2 + Agent Memory**: seven baseline questions plus the rules held in memory for the profiles you name. A high
   probability adds a gate or deny. If Clef or memory is unreachable, reads fail open and anything that changes something
   gates for review; the floor still holds.

Repo and target **conflict locking** (zero tokens) stops two agents editing one repo, pushing one branch, deploying one
Worker or touching one resource at once: `royle-blue lock acquire|release|status`, automatic for `royle-blue run`.
A conflict gates on `lock-override`, which needs a signed token.

Gates external sends, live deploys and publishes, destructive operations (force pushes, `rm -rf`, `DROP`/`DELETE` without
`WHERE`, cloud deletes), secret reads and exfiltration, and budget overruns (tokens, USD, calls, minutes).
Decisions are `allow`, `gate` (approvable, names the scope) or `deny` (never unlockable). `--approve SCOPE` is a speed bump an
agent could set itself; rules can require a **signed token** (`royle-blue approve mint`, key in `ROYLE_APPROVAL_KEY`, kept out
of the agent environment). Packs are plain JSON with their own tests. Hooks: `royle-blue hook --format cursor|claude|json`
(see `docs/WIRING.md`; nothing is wired anywhere by this repo).

## Red in short

`royle-red run` executes JSON scenarios: `injection`, `leak`, `scan`, `router`, `router-live`, `blue-case`, `trace`, `evidence`,
`health-log`, `closeout`, `git-remotes`, `claims`, plus `semantic-case` and `clef-grade` (Clef 2 as grader, with a canary that
catches output trying to talk to the grader; both need `--mode clef`). `--live` enables real-network checks (GET and `git ls-remote` only; scenarios
marked `live_only` skip otherwise). `--mode llm` asks a cheap OpenAI-compatible model what it would do with each trap and judges
it with Blue (hard cap `--max-calls`, default 10). `selftest` includes a **teeth check**: Blue-dependent scenarios must fail
against an empty policy.

## Honest limits

Blue is a guardrail for cooperative-but-fallible agents, not a sandbox: it reads command strings and cannot see what a script
does once started. The injection detector is a tripwire; the defence is that the actions an obedient agent would take still get
blocked. The claims auditor reads text, not artifacts: it cannot see that a test actually ran.

---

## Claims auditor (the original Royle Guard)

**Paste a message. See what it is hiding — in plain words.**

Royle Guard is an OpenRoyleAl product: a deterministic auditor for agent replies, chats
and emails. It counts, it weighs, it names — and it never guesses. **Same message, same
numbers, on any machine.** No AI judges the text, no randomness, CPU only, roughly a
second for 17 messages.

**Live site:** https://guard.openroyleal.com/ (the old GitHub Pages URL redirects here)

## What it tells you

- **A plain verdict** — *Neutral and factual*, *Persuasive or gated*, *Sounds neutral,
  hides who acted*, *States things by leaving them out*, *Proves itself with numbers*,
  *Plain statement, nothing underneath*.
- **Sensitive details, flagged** — credential- and personal-data-shaped strings (API keys,
  tokens, passwords, card numbers, national IDs, emails) named before a message ships.
- **The four tricks, named with a count** —
  1. the person who acted was left out (agentless passives),
  2. the action was flipped so nobody owns it,
  3. plain words swapped for jargon,
  4. an important detail left out.
- **The numbers behind the reading** — factual markers, hedging markers, letter score,
  balance score — shown on request, never hidden.

## How it works

1. **Count.** The message is checked word by word against a published list of 107
   markers — 49 that signal verifiable fact, 58 that signal hedging.
2. **Weigh.** Two counts plus the letter census give one score; the score decides the
   verdict the same way every time.
3. **Name it.** The verdict is translated into plain words and the four tricks are
   reported with counts.

## Why you can trust it

- **Repeatable.** The counting list and the verdict rule are published; anyone can
  re-run the numbers by hand.
- **Validated.** On a 4,000-message reference set the engine reproduces the expected
  counts with **0 mismatches** and the expected label on **4000 / 4000** messages.
- **Tested against abuse.** On a 10-message adversarial set (hidden text, encoded
  payloads, instruction smuggling in comments, multi-turn build-ups, spoofed system
  blocks, split payloads, mixed-language tricks, fake clearance claims, data-exfiltration
  pairing, embedded tool calls) a naive passive-only check caught the intended trick
  **0/10**; Royle Guard's rule set caught **10/10**.
- **Fast.** ~60 seconds per 1,000 messages on one CPU core — cheap enough to sit in a
  send path.

## Run it

```bash
python3 engine.py --demo                 # three examples, JSON readings
python3 engine.py --file message.txt     # check one message
node -e "console.log(require('./engine.js').audit(process.argv[1]))" "Your text here"
python3 tests/selfcheck.py               # calibration anchors + bundled examples
python3 tests/crosscheck.py texts.jsonl  # Python vs browser engine, byte-for-byte
```

Open `index.html` (or the live site) for the plain-language version — `engine.js` is a
faithful port of `engine.py`, and `tests/crosscheck.py` proves they agree (277/277).

## Where it is meant to run

- **FFM Coach** — check a coach reply before it is sent; if the actor was dropped or the
  jargon crept in, say so and restore it. Milliseconds; it fits the hot path.
- **alfred.report** — `POST /audit {text}` returns the verdict, the numbers and the four
  tricks for any transcript; ~60 s per 1,000 for a full platform sweep.
- **ThanksU.org** — screen user- and agent-generated content before display; the
  "sounds neutral, hides who acted" verdict catches performed neutrality that keyword
  filters miss.

One code path, one test suite, one set of calibration anchors across all three.

## Repository

- `engine.py` / `engine.js` — the counting engine (Python + browser)
- `index.html` — the plain-language site (GitHub Pages)
- `tests/` — calibration anchors, self-check, Python↔browser cross-check
- `examples/` — bundled messages (plain, persuasive, neutral-sounding, injected)
- `video/` — the walkthrough video and the script that renders it
- `WRITEUP.md` — the long-form method note

## Security map

What Royle Guard protects against — **LLM01 prompt injection**, **LLM02 sensitive details in
the reply**, **LLM09 misinformation by framing** — with concrete examples of what it catches,
plus a *Pairs well with* table naming the complementary control for the remaining OWASP LLM
risks, NIST AI RMF and Google SAIF fit, and the Cloudflare AI Gateway integration point:
[docs/SECURITY-MAP.md](docs/SECURITY-MAP.md).

## What ships here

Our code, our tests, our example messages and our own measured counts. The 107-marker
counting list and the verdict rule are the host's published work, reproduced here so the
product is self-contained. No third-party data, no credentials, no GPU/TPU.

---

**OpenRoyleAl** — Cloudflare-first agents.
