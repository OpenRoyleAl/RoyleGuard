# Wiring Blue into a tool (review first)

This repo does not touch any running tool. When you decide to wire Blue in, start in **observe mode**:

1. Run `royle-blue hook --format json --audit /tmp/blue.jsonl` from the hook and ignore the exit code at first.
   Read the audit log for a few days for false positives.
2. Tune your private pack, then switch to enforcing: `--format cursor` (answers `permission: allow|deny`, or `ask`
   with `--ask`) or `--format claude` (exit code 2 plus a reason on stderr).
3. Put the approval key (`ROYLE_APPROVAL_KEY`) only where the human mints tokens, never in the agent environment.

Hook payload field names vary by host and version. `src/hook.mjs` reads common shapes (`command`, `tool_name`,
`tool_input`, `server`, `namespace`/`toolName`) and is covered by fixtures only: confirm against your host before
enforcing.

For a plain wrapper, alias risky binaries through `royle-blue run -- <command>`; output is redacted as it streams.
