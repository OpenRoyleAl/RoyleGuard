// Gateway-only inference guard for RoyleGuard.
//
// The alfred-report AI Gateway is the only path for inference — Workers AI
// included. It is the only place that records tokens, cached tokens and cost, so
// a call that skips it is invisible spend. Clef 2 ran straight to
// api.cloudflare.com/.../ai/run until 2026-12-15: no telemetry, no caching, on our
// highest-volume repeatable call.
//
// This is a source scan: no network, no credentials, no model call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SCAN = ['worker', 'blue', 'red', 'scripts', 'integrations'];
const EXT = new Set(['.mjs', '.js', '.ts']);

function sources(dir) {
  const out = [];
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sources(path));
    else if (EXT.has(extname(path))) out.push(path);
  }
  return out;
}

/** Every `start` occurrence and the text through the matching `)`. */
function callsOf(text, start) {
  const found = [];
  const re = new RegExp(start.source, 'g');
  for (let m = re.exec(text); m; m = re.exec(text)) {
    let depth = 0;
    let i = m.index + m[0].length - 1;
    for (; i < text.length; i++) {
      if (text[i] === '(') depth++;
      else if (text[i] === ')') {
        depth--;
        if (depth === 0) break;
      }
    }
    found.push({ index: m.index, call: text.slice(m.index, i + 1) });
  }
  return found;
}

const DIRECT = /https?:\/\/(api\.cloudflare\.com\/client\/v4\/accounts\/[^/'"`]+\/ai|api\.openai\.com|api\.anthropic\.com|generativelanguage\.googleapis\.com)/;

export function audit(file, text) {
  const findings = [];
  const lineOf = (index) => text.slice(0, index).split('\n').length;

  for (const { index, call } of callsOf(text, /\benv\.AI\.run\s*\(/)) {
    if (!/\bgateway\s*:/.test(call)) {
      findings.push({ file, line: lineOf(index), rule: 'env.AI.run without gateway' });
    }
  }
  for (const { index, call } of callsOf(text, /\bcreateAI\s*\(/)) {
    if (!/\bid\s*:/.test(call)) {
      findings.push({ file, line: lineOf(index), rule: 'createAI without gateway id' });
    }
  }
  const host = DIRECT.exec(text);
  if (host) findings.push({ file, line: lineOf(host.index), rule: 'direct model API host' });
  for (const { index } of callsOf(text, /\bnew\s+(?:OpenAI|Anthropic|GoogleGenerativeAI)\s*\(/)) {
    findings.push({ file, line: lineOf(index), rule: 'vendor SDK client' });
  }
  return findings;
}

test('no inference call bypasses the alfred-report AI Gateway', () => {
  const findings = SCAN.flatMap((d) => sources(join(ROOT, d))).flatMap((f) => audit(f.replace(ROOT, ''), readFileSync(f, 'utf8')));
  assert.deepEqual(findings, [], `inference must go through AI Gateway:\n${findings.map((f) => `  ${f.file}:${f.line} [${f.rule}]`).join('\n')}`);
});

test('the audit itself catches a bypass', () => {
  assert.equal(audit('a', 'await env.AI.run(M, input);').length, 1);
  assert.equal(audit('b', 'await env.AI.run(M, input, { gateway: { id: "alfred-report" } });').length, 0);
  assert.equal(audit('c', 'await fetch(`https://api.cloudflare.com/client/v4/accounts/${a}/ai/run/${m}`);').length, 1);
  assert.equal(audit('d', 'const c = new OpenAI({});').length, 1);
  assert.equal(audit('e', 'const ai = createAI({ binding: env.AI });').length, 1);
});

test('the REST runner targets the gateway, not api.cloudflare.com', async () => {
  const { restRunner, gatewayUrl } = await import('../red/src/clef-runner.mjs');
  const url = gatewayUrl('acct', 'model/x');
  assert.match(url, /^https:\/\/gateway\.ai\.cloudflare\.com\/v1\/acct\/alfred-report\/workers-ai\/model\/x$/);

  let seen;
  const fake = async (u, init) => {
    seen = { u, init };
    return { ok: true, json: async () => ({ success: true, result: { ok: true } }) };
  };
  const run = restRunner({ ROYLE_CF_ACCOUNT_ID: 'acct', ROYLE_CF_API_TOKEN: 't' }, fake);
  await run({ prompt: 'x' }, { layer: 'red', missionId: 'M-1' });
  assert.match(seen.u, /gateway\.ai\.cloudflare\.com/);
  assert.ok(Number(seen.init.headers['cf-aig-cache-ttl']) >= 60);
  const meta = JSON.parse(seen.init.headers['cf-aig-metadata']);
  assert.equal(meta.app, 'royle-guard');
  assert.equal(meta.layer, 'red');
  assert.equal(meta.mission, 'M-1');
});
