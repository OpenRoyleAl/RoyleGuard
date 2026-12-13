# Runtime watch (Blue RoyleGuard)

`royle-blue watch` is zero-token runtime supervision. The engine is public and generic; the targets are private.
Nothing in this repository knows a host, port, pane name or client. Those live in a private pack's `watch` block.

```bash
royle-blue watch status --pack private.json        # groups, intervals, last pass, failing checks
royle-blue watch run    --pack private.json --dry  # one pass now, report only
royle-blue watch run    --pack private.json        # one pass now, act
royle-blue watch tick   --pack private.json        # cron entrypoint; honours each group's interval
royle-blue watch tick   --pack private.json --group tunnels --force
```

Exit code `0` means the pass ran (issues are reported, not fatal). `1` means no groups matched or the pack is invalid.

## Pack shape

```json
{
  "id": "my-private",
  "version": 1,
  "watch": {
    "state_dir": "~/.local/state/royle-guard/watch",
    "log": "~/logs/royle-guard-watch.log",
    "default_timeout": 30,
    "default_failures": 1,
    "default_cooldown": 900,
    "quiet_hours": { "tz": "Europe/London", "start": 23, "end": 7 },
    "notify": { "command": ["herdr", "gram", "send"], "prefix": "watch" },
    "groups": [
      {
        "id": "public",
        "every": 60,
        "checks": [
          { "id": "site", "type": "http", "url": "https://example.com/health", "ok_codes": [200] },
          {
            "id": "tunnel",
            "type": "tcp-banner",
            "port": 2223,
            "prefix": "SSH-",
            "failures": 4,
            "action": { "command": ["systemctl", "restart", "cloudflared-example"] }
          }
        ]
      }
    ]
  }
}
```

`watch` may appear in more than one loaded pack. Settings merge in load order; the last value wins, and groups
concatenate. Rule ids must be unique inside a group. `validatePack` rejects an unknown check type or a missing field
before the first tick.

## Checks

| `type` | Fields | Passes when |
|---|---|---|
| `command` | `command` (array) or `shell` (string), `ok_codes` | the exit code is in `ok_codes` (default `[0]`). If stdout is JSON, it is read as issues (below). |
| `http` | `url`, `ok_codes` (default `[200]`), `body_contains`, `json: {path, equals}`, `headers`, `method` | the status is allowed and the optional body/JSON assertions hold. |
| `tcp-banner` | `host` (default `127.0.0.1`), `port`, `prefix`, `read_timeout` | the port opens and the first line starts with `prefix`. |
| `process` | `pattern` | `pgrep -f pattern` finds a process. |

Common fields: `id`, `type`, `timeout`, `failures`, `cooldown`, `notify`, `action`, `env`, `cwd`, `ok_codes`.

## Issues and actions

A `command` check can print one JSON object, an array, or `{ "issues": [...] }`. Each issue is:

```json
{
  "id": "pane-3",
  "ok": false,
  "detail": "no output for 3 passes",
  "notify": "pane 3 is stuck",
  "critical": false,
  "cooldown": 3600,
  "vars": { "pane": "w1:p3" },
  "action": { "command": ["herdr", "agent", "restart", "{pane}"] }
}
```

`{var}` placeholders in an action are filled from the issue's `vars`. Without JSON, the check has one issue whose
`ok` comes from the exit code.

An issue must fail `failures` times in a row (default 1) before it acts. After acting, its counter resets; on failure it
cools down for `cooldown` seconds (default 900). Every action passes through Blue's policy first:

- `allow` → the action runs.
- `gate` → the action is skipped and a "needs Blue approval" notice is sent once per day.
- `deny` → the action is skipped and a "Blue denied" notice is sent once per day.

The watch never mints its own approval and never bypasses the floor.

## Notifications and quiet hours

`notify.command` is an argv array. The message is appended as the final argument. If it is a string, it runs through
`/bin/bash -lc` with the message JSON-quoted. Without a command, the message is written to the log.

Non-critical notices during `quiet_hours` are queued in `state_dir/notify-queue` and flushed on the first pass outside
the window. `critical: true` bypasses quiet hours. Successful fixes are marked per issue per day so a flapping check
does not spam.

## State and locking

State lives under `state_dir` (default `~/.local/state/royle-guard/watch`):

- `last-<group>.json` — last pass time, for `tick` intervals
- `fails-<group>-<check>-<key>.json` — consecutive failure counter and cooldown
- `notified-<key>-<day>` — notification dedupe
- `notify-queue` — quiet-hours backlog
- `run.lock` — pid lock; a second concurrent tick skips cleanly

The log defaults to `~/logs/royle-guard-watch.log`.

## Cron

One line is enough:

```cron
* * * * * /path/to/royle-guard/blue/bin/royle-blue.mjs watch tick --pack /path/to/private.json
```

`tick` runs the fast groups every minute and slower groups on their `every` seconds. Use `run` for a manual full pass.
