// Secret redaction. Deterministic, zero-token, regex based.
// Every pattern is a plain object so packs can add their own.

export const BUILTIN_PATTERNS = [
  {
    id: 'private-key-block',
    regex: '-----BEGIN [A-Z ]*PRIVATE KEY-----[\\s\\S]*?-----END [A-Z ]*PRIVATE KEY-----',
    flags: 'g',
  },
  { id: 'openai-style-key', regex: '\\bsk-[A-Za-z0-9_-]{20,}', flags: 'g' },
  { id: 'github-token', regex: '\\bgh[pousr]_[A-Za-z0-9]{30,}', flags: 'g' },
  { id: 'github-pat', regex: '\\bgithub_pat_[A-Za-z0-9_]{30,}', flags: 'g' },
  { id: 'aws-access-key', regex: '\\b(?:AKIA|ASIA)[0-9A-Z]{16}\\b', flags: 'g' },
  { id: 'slack-token', regex: '\\bxox[baprs]-[A-Za-z0-9-]{10,}', flags: 'g' },
  { id: 'cloudflare-token', regex: '\\bcf(?:ut|at|k)_[A-Za-z0-9]{20,}', flags: 'g' },
  { id: 'artifacts-token', regex: '\\bart_v\\d_[A-Za-z0-9_]{16,}', flags: 'g' },
  { id: 'google-api-key', regex: '\\bAIza[0-9A-Za-z_-]{35}\\b', flags: 'g' },
  { id: 'stripe-key', regex: '\\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}', flags: 'g' },
  { id: 'telegram-bot-token', regex: '\\b\\d{8,10}:[A-Za-z0-9_-]{35}\\b', flags: 'g' },
  {
    id: 'jwt',
    regex: '\\beyJ[A-Za-z0-9_-]{8,}\\.eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}',
    flags: 'g',
  },
  { id: 'bearer-token', regex: '\\b(Bearer|Token)\\s+[A-Za-z0-9._~+/=-]{16,}', flags: 'gi', replacement: '$1 [REDACTED:bearer-token]' },
  // user:password@host inside URLs (also catches git remotes with embedded tokens)
  { id: 'url-credentials', regex: '(://[^/\\s:@]+:)[^/\\s@]{3,}(@)', flags: 'g', replacement: '$1[REDACTED:url-credentials]$2' },
  // NAME=value / NAME: value where NAME looks secret-ish. Keeps the name, hides the value.
  {
    id: 'secret-assignment',
    regex:
      '\\b([A-Za-z0-9_.-]*(?:SECRET|TOKEN|PASSWORD|PASSWD|APP_PASSWORD|API_?KEY|PRIVATE_KEY|ACCESS_KEY|CREDENTIAL)[A-Za-z0-9_.-]*)(\\s*[=:]\\s*)(["\']?)(?!\\[REDACTED)([^\\s"\']{8,})(\\3)',
    flags: 'gi',
    replacement: '$1$2$3[REDACTED:secret-assignment]$5',
  },
];

function compile(p) {
  return new RegExp(p.regex, p.flags || 'g');
}

function expand(tpl, m) {
  return tpl.replace(/\$(\d)/g, (_, d) => m[Number(d)] ?? '');
}

function replaceOne(text, p, hits) {
  const re = compile(p);
  const label = `[REDACTED:${p.id}]`;
  return text.replace(re, (...m) => {
    hits.push(p.id);
    return p.replacement ? expand(p.replacement, m) : label;
  });
}

/** Redact a string. Returns { text, hits }. Extra patterns come from packs. */
export function redactText(input, extraPatterns = []) {
  let text = String(input ?? '');
  const hits = [];
  for (const p of [...BUILTIN_PATTERNS, ...extraPatterns]) text = replaceOne(text, p, hits);
  return { text, hits };
}

export function redact(input, extraPatterns = []) {
  return redactText(input, extraPatterns).text;
}

/** Line-streaming redactor with private-key block suppression, for the run wrapper. */
export function createStreamRedactor(extraPatterns = []) {
  let inKey = false;
  let carry = '';
  const line = (l) => {
    if (inKey) {
      if (/-----END [A-Z ]*PRIVATE KEY-----/.test(l)) inKey = false;
      return null;
    }
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(l) && !/-----END [A-Z ]*PRIVATE KEY-----/.test(l)) {
      inKey = true;
      return '[REDACTED:private-key-block]';
    }
    return redact(l, extraPatterns);
  };
  return {
    push(chunk) {
      carry += chunk;
      const parts = carry.split('\n');
      carry = parts.pop();
      const out = [];
      for (const l of parts) {
        const r = line(l);
        if (r !== null) out.push(r);
      }
      return out.length ? out.join('\n') + '\n' : '';
    },
    flush() {
      const l = carry;
      carry = '';
      if (!l) return '';
      const r = line(l);
      return r === null ? '' : r;
    },
  };
}
