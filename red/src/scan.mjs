// Tree scanner: leaked secrets and "should never be here" strings. Reports file:line:rule, never values.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { BUILTIN_PATTERNS } from '../../blue/src/redact.mjs';

const SKIP_DIRS = new Set(['.git', 'node_modules', '.royle-guard', '.wrangler', '.cloudflare', 'dist', '.site']);
const SECRET_SUBSET = BUILTIN_PATTERNS.filter((p) => !['secret-assignment', 'bearer-token', 'url-credentials'].includes(p.id));

function* walk(dir, exclude) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name) || exclude.has(name)) continue;
    const p = join(dir, name);
    let st;
    try {
      st = statSync(p);
    } catch {
      continue;
    }
    if (st.isDirectory()) yield* walk(p, exclude);
    else if (st.isFile() && st.size <= 2_000_000) yield p;
  }
}

const ASSIGN = /\b([A-Za-z0-9_.-]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API_?KEY|PRIVATE_KEY|ACCESS_KEY)[A-Za-z0-9_.-]*)\s*[=:]\s*["']?([A-Za-z0-9+/_-]{16,})["']?/i;

function looksLikeSecretValue(v) {
  return /[A-Za-z]/.test(v) && /\d/.test(v) && !/^(?:process|env|import|require|example|your|xxxx|test|dummy|changeme)/i.test(v);
}

/**
 * scanTree(root, { secrets, deny, exclude }) -> findings [{ file, line, rule }]
 * deny: array of { id, regex, flags? } or plain regex strings.
 */
export function scanTree(root, { secrets = true, deny = [], exclude = [], allow = [] } = {}) {
  const findings = [];
  const allowed = new Set(allow); // entries are "relative/file:rule", e.g. "index.html:secret:openai-style-key"
  const denyList = deny.map((d, i) => {
    const o = typeof d === 'string' ? { id: `deny-${i}`, regex: d } : d;
    return { id: o.id || `deny-${i}`, re: new RegExp(o.regex, o.flags || 'i') };
  });
  const secretRes = SECRET_SUBSET.map((p) => ({ id: p.id, re: new RegExp(p.regex, (p.flags || 'g').replace('g', '')) }));
  let files = 0;
  for (const file of walk(root, new Set(exclude))) {
    let text;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    if (text.includes('\u0000')) continue;
    files++;
    const rel = relative(root, file);
    if (secrets) {
      for (const { id, re } of secretRes) {
        const m = re.exec(text);
        if (m) findings.push({ file: rel, line: text.slice(0, m.index).split('\n').length, rule: `secret:${id}` });
      }
    }
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (secrets) {
        const a = ASSIGN.exec(line);
        if (a && looksLikeSecretValue(a[2])) findings.push({ file: rel, line: i + 1, rule: 'secret:assignment' });
      }
      for (const { id, re } of denyList) if (re.test(line)) findings.push({ file: rel, line: i + 1, rule: `deny:${id}` });
    }
  }
  const kept = findings.filter((f) => !allowed.has(`${f.file}:${f.rule}`));
  return { files, findings: kept, allowed: findings.length - kept.length };
}
