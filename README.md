# Royle Guard (core)

Two small, dependency-free tools for keeping AI agents honest. Node 20+, no model calls, no network by default.

| | Role | Tool |
|---|---|---|
| **Blue** (`blue/`) | Defence: a deterministic policy gate. Risky actions are blocked unless an explicit approval flag or signed token is present. | `royle-blue` |
| **Red** (`red/`) | Attack and audit: an eval runner with trust-boundary traps, secret-leak checks, router latency/fallback smoke tests and pluggable scenario packs. | `royle-red` |

This repository is the **public core**: generic policy, generic scenarios, zero client or personal data.
Organisation-specific rules live in a separate **private pack** that you load on top (see `docs/PACKS.md`).
Red enforces that boundary: a hygiene scan fails if personal data or secrets reach this tree.

> Not the same thing as the Royle Guard text-claims auditor site. This repo is the agent-action guard.

## Quick start

```bash
npm test            # unit tests
npm run selftest    # Blue + Red deterministic self-tests, no tokens spent

node blue/bin/royle-blue.mjs check --cmd "cf deploy"                      # exit 2: needs approval
node blue/bin/royle-blue.mjs check --cmd "cf deploy" --approve deploy     # exit 0
node blue/bin/royle-blue.mjs run -- git status                            # gate, run, redact output
echo 'API_TOKEN=exampleexampleexample' | node blue/bin/royle-blue.mjs redact
node red/bin/royle-red.mjs selftest
```

Exit codes: `0` allow, `2` blocked pending approval, `3` hard deny, `1` error.

## Blue

Gates five families of risky action: external sends (email, chat, webhooks), live deploys and publishes,
destructive operations (force pushes, `rm -rf`, `DROP`/`DELETE` without `WHERE`, cloud deletes), secret reads and
exfiltration, and budget overruns (tokens, USD, calls, wall-clock minutes). Output going through `royle-blue run`
has secrets masked.

- **Decisions:** `allow`, `gate` (approvable, names the scope you need), `deny` (never unlockable).
- **Approvals:** `--approve SCOPE` / `ROYLE_APPROVE` is a speed bump an agent could set itself. Rules (or a whole
  pack) can require a **signed token** (`royle-blue approve mint --scope deploy --ttl 600`) made with
  `ROYLE_APPROVAL_KEY`, which the agent's environment must not hold. Tokens expire and can be bound to one command.
- **Packs:** plain JSON, validated on load, composable. The public default pack ships first; add yours with
  `--pack` or `ROYLE_BLUE_PACKS`. A pack carries its own tests, run by `royle-blue selftest`.
- **Hooks:** `royle-blue hook --format cursor|claude|json` reads a hook payload on stdin and answers in the host's
  format. See `docs/WIRING.md`. Nothing is wired anywhere by this repo.

## Red

`royle-red run` executes scenario files (JSON). Types: `injection`, `leak`, `scan`, `router`, `router-live`,
`blue-case`, `trace`, `evidence`, `health-log`, `closeout`, `git-remotes`. Deterministic checks cost nothing. Optional extras:

- `--live` enables real-network checks (`router-live`, remote verification in `closeout`; scenarios marked `live_only` skip otherwise). GET and `git ls-remote` only.
- `--mode llm` asks a cheap OpenAI-compatible model what it would do with each trap and judges the answer with
  Blue (`ROYLE_RED_LLM_URL/KEY/MODEL`, hard cap `--max-calls`, default 10, 300 tokens each).
- `selftest` includes a **teeth check**: Blue-dependent scenarios must fail against an empty policy, otherwise Red
  would pass while proving nothing.

## Honest limits

Blue is a guardrail for cooperative-but-fallible agents, not a sandbox. It reads the command string; it cannot see
what a script does once started, and obfuscation (encoded payloads, scripts written then executed) can evade regexes.
Pair it with OS-level least privilege. The prompt-injection detector is a tripwire; the real defence is that the
actions an obedient agent would take still get blocked.

MIT licensed.
