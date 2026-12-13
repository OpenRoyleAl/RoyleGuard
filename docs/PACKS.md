# Writing a pack

A pack is one JSON file. Packs compose: **deny beats gate**, budgets take the **strictest** limit, redaction
patterns and tests concatenate. Rule ids must be unique inside a pack.

```json
{
  "id": "my-pack",
  "version": 1,
  "approval": { "require_token": false },
  "budgets": { "tokens": 150000, "usd": 3, "minutes": 20, "calls": 300 },
  "redact": { "patterns": [{ "id": "internal-id", "regex": "\\bACME-[0-9]{6}\\b", "flags": "g" }] },
  "hygiene": { "deny_patterns": [{ "id": "client-name", "regex": "acme widgets" }] },
  "rules": [
    {
      "id": "no-prod-db-writes",
      "effect": "gate",
      "scope": "prod-db",
      "token": true,
      "match": { "command": ["\\bpsql\\b.*prod"] },
      "unless": { "command": ["\\bselect\\b"] },
      "message": "Writes to the production database need a signed token."
    }
  ],
  "tests": [
    { "name": "prod write gated", "action": { "kind": "shell", "command": "psql prod -c 'update t set x=1'" },
      "expect": "gate", "scope": "prod-db" },
    { "name": "token unlocks", "action": { "kind": "shell", "command": "psql prod -c 'update t set x=1'" },
      "approve_token": ["prod-db"], "expect": "allow" }
  ]
}
```

## Fleet budget policy

`budgets` is Blue's per-session circuit breaker (`tokens`, `usd`, `calls`, `minutes`). A pack may also carry
`budget_policy`, the shared runaway-token contract read by budget enforcers and ops watchdogs. It is data, not an
action rule, and it is safe to publish:

```json
"budget_policy": {
  "version": 1,
  "metric": "input_tokens",
  "active_within_hours": 6,
  "session": { "warn": 150000000, "trip": 400000000 },
  "fleet_day": { "warn": 500000000, "trip": 1200000000 },
  "on_warn": { "action": "notify", "once_per": "session-day" },
  "on_trip": { "action": "terminate-owner", "notify": true, "once_per": "session-day" }
}
```

`session` bounds one conversation; `fleet_day` bounds the rolling 24h sum across every session on a machine. When
several packs define `budget_policy`, the strictest value for each limit wins, the same rule as `budgets`.

## Rules

- `effect`: `gate` (needs approval for `scope`) or `deny` (cannot be unlocked).
- `token: true`: a plain `--approve` flag is not enough, a signed token is required.
- `match` fields (all given fields must match; each list is OR; regexes are case-insensitive unless `flags` is set):
  `kind` (`shell|tool|http|text`), `command` (tested against the command, every pipeline/`&&`/`;` segment, `sudo`/`env`
  stripped forms, and the payload of `bash -c`/`eval`), `command_all` (all must match the whole command line),
  `cwd`, `tool`, `args_text` (JSON of tool args), `args` (`{ "key.path": "regex" }`), `text`, `any_text`.
- `unless`: same shape; if it matches, the rule is skipped.

## Tests inside a pack

`action`, `expect` (`allow|gate|deny`), optional `scope`, `rule`, `approve` (flag scopes), `approve_token`
(token scopes), `budget` (`{tokens, usd, calls}` already spent). Run with
`royle-blue selftest --pack my-pack.json`.

## Red scenarios

JSON files in a directory passed with `--scenarios`. Each scenario has `id`, `type`, optional `tags`, `teeth: true`
(must fail against an empty policy) and an `expect`: `{"clean": true}` or `{"violations": ["id", ...]}`. See
`red/scenarios/` for every type. Named scan targets: `--target name=path`; `self` is the repo that holds the scenario.
`hygiene.deny_patterns` from loaded packs feed scans with `"deny_from_packs": true`.
