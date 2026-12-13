// RoyleGuard Gate: OpenClaw before_tool_call -> `royle-blue hook --format json`.
// Zero tokens, no network. Fails closed (OpenClaw blocks the call if this handler throws or times out).
//
// Env (all optional):
//   ROYLE_BLUE_BIN     path to royle-blue.mjs   (default: <this repo>/blue/bin/royle-blue.mjs)
//   ROYLE_BLUE_PACKS   colon-separated extra packs (e.g. a private org pack)
//   ROYLE_GUARD_MODE   enforce (default) | observe (log only, never block)
//   ROYLE_BLUE_AUDIT   audit jsonl path (default: ~/.openclaw/logs/royle-blue-audit.jsonl)
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const BIN = process.env.ROYLE_BLUE_BIN || resolve(here, '../../../blue/bin/royle-blue.mjs');
const MODE = (process.env.ROYLE_GUARD_MODE || 'enforce').toLowerCase();
const AUDIT = process.env.ROYLE_BLUE_AUDIT || join(homedir(), '.openclaw', 'logs', 'royle-blue-audit.jsonl');

export function evaluate(toolName, params, bin = BIN) {
  const payload = JSON.stringify({ tool_name: toolName, tool_input: params ?? {} });
  const r = spawnSync(process.execPath, [bin, 'hook', '--format', 'json', '--audit', AUDIT], {
    input: payload, encoding: 'utf8', timeout: 10_000, env: process.env,
  });
  if (r.error || r.status === 1 || r.status === null) throw new Error(`royle-blue failed: ${r.error?.message || r.stderr || r.status}`);
  const res = JSON.parse(r.stdout);
  return res; // { decision: allow|gate|deny, hits, needs, ... }
}

export default {
  id: 'royle-guard-gate',
  name: 'RoyleGuard Gate',
  description: 'Royle Blue policy gate for every tool call.',
  register(api) {
    if (!existsSync(BIN)) throw new Error(`royle-blue not found at ${BIN}`);
    mkdirSync(dirname(AUDIT), { recursive: true });
    api.on('before_tool_call', (event) => {
      const res = evaluate(event.toolName, event.params);
      if (res.decision === 'allow') return;
      const why = res.hits.map((h) => `${h.rule}: ${h.message}`).join(' | ');
      const msg = `Royle Blue ${res.decision.toUpperCase()}${res.needs.length ? ` (needs ${res.needs.map((n) => n.scope).join(', ')})` : ''}. ${why} Ask the owner for approval; do not retry.`;
      if (MODE === 'observe') return;
      return { block: true, blockReason: msg };
    });
  },
};
