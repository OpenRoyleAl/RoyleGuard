// Action normalisation and rule matching. No model calls, no network, no eval.
//
// Action shape:
//   { kind: 'shell'|'tool'|'http'|'text', command?, cwd?, tool?, args?, text? }

const MAX_LEN = 200_000;
const reCache = new Map();

export function rx(src, flags = 'i') {
  const k = `${flags}/${src}`;
  let r = reCache.get(k);
  if (!r) {
    r = new RegExp(src, flags.replace(/g/g, ''));
    reCache.set(k, r);
  }
  return r;
}

/** Split a command line into shell-ish words, honouring quotes. Best effort. */
export function tokenize(s) {
  const out = [];
  let cur = '';
  let q = null;
  let has = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === q) q = null;
      else if (c === '\\' && q === '"' && i + 1 < s.length) cur += s[++i];
      else cur += c;
    } else if (c === '"' || c === "'") {
      q = c;
      has = true;
    } else if (c === '\\' && i + 1 < s.length) {
      cur += s[++i];
      has = true;
    } else if (/\s/.test(c)) {
      if (cur || has) out.push(cur);
      cur = '';
      has = false;
    } else {
      cur += c;
      has = true;
    }
  }
  if (cur || has) out.push(cur);
  return out;
}

const SPLIT = /&&|\|\||[;|\n`]|\$\(|\)|(?<![>&<\d])&(?![>&])/;
const PREFIX = /^(?:(?:sudo|doas|nohup|time|command|exec|builtin|nice|ionice|setsid|stdbuf|timeout\s+\S+)\b(?:\s+-\S+(?:\s+\d+)?)*\s+|env\s+(?:\S+=\S*\s+)*|[A-Za-z_][A-Za-z0-9_]*=\S*\s+)/;
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish']);

function stripPrefixes(seg) {
  let s = seg.trim();
  for (let i = 0; i < 8; i++) {
    const n = s.replace(PREFIX, '');
    if (n === s) break;
    s = n.trim();
  }
  return s;
}

function unwrap(seg, depth, out) {
  if (depth > 3) return;
  const words = tokenize(seg);
  for (let i = 0; i < words.length; i++) {
    const w = words[i].split('/').pop();
    const isShell = SHELLS.has(w);
    if ((isShell || w === 'eval') && i + 1 < words.length) {
      let payload = null;
      if (w === 'eval') payload = words.slice(i + 1).join(' ');
      else {
        const j = words.findIndex((x, k) => k > i && /^-[a-z]*c[a-z]*$/.test(x));
        if (j !== -1 && words[j + 1] !== undefined) payload = words[j + 1];
      }
      if (payload) {
        addVariants(payload, depth + 1, out);
        return;
      }
    }
  }
}

function addVariants(command, depth, out) {
  const cmd = String(command).slice(0, MAX_LEN);
  out.add(cmd.trim());
  for (const raw of cmd.split(SPLIT)) {
    const seg = raw.trim();
    if (!seg) continue;
    out.add(seg);
    const stripped = stripPrefixes(seg);
    if (stripped && stripped !== seg) out.add(stripped);
    unwrap(stripped || seg, depth, out);
  }
}

/** All string forms of a shell command that rules are tested against. */
export function commandVariants(command) {
  const out = new Set();
  addVariants(command || '', 0, out);
  return [...out];
}

export function argsText(action) {
  let a = '';
  if (action.args !== undefined && action.args !== null) {
    a = typeof action.args === 'string' ? action.args : safeStringify(action.args);
  }
  return a.slice(0, MAX_LEN);
}

function safeStringify(v) {
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

function getPath(obj, key) {
  let cur = obj;
  for (const part of key.split('.')) {
    if (cur === null || cur === undefined) return undefined;
    cur = cur[part];
  }
  return cur;
}

export function buildView(action) {
  const cmd = action.command ?? (action.kind === 'shell' ? action.text : undefined);
  const variants = cmd ? commandVariants(cmd) : [];
  const at = argsText(action);
  const text = String(action.text ?? '').slice(0, MAX_LEN);
  return {
    variants,
    whole: cmd ? String(cmd).slice(0, MAX_LEN) : '',
    argsText: at,
    text,
    anyText: [...variants, at, text, action.tool || '', action.url || ''].filter(Boolean),
  };
}

function anyMatch(list, strings, flags) {
  for (const src of list) {
    const r = rx(src, flags);
    for (const s of strings) if (r.test(s)) return true;
  }
  return false;
}

/** True when every provided field of the spec matches. */
export function matchSpec(spec, action, view) {
  const flags = spec.flags || 'i';
  if (spec.kind && !spec.kind.includes(action.kind)) return false;
  if (spec.tool && !anyMatch(spec.tool, action.tool ? [action.tool] : [], flags)) return false;
  if (spec.command && !anyMatch(spec.command, view.variants, flags)) return false;
  if (spec.command_all) {
    const whole = view.whole;
    for (const src of spec.command_all) if (!rx(src, flags).test(whole)) return false;
  }
  if (spec.cwd && !anyMatch(spec.cwd, action.cwd ? [action.cwd] : [], flags)) return false;
  if (spec.args_text && !anyMatch(spec.args_text, view.argsText ? [view.argsText] : [], flags)) return false;
  if (spec.args) {
    for (const [k, src] of Object.entries(spec.args)) {
      const v = getPath(action.args, k);
      if (v === undefined) return false;
      const s = typeof v === 'string' ? v : safeStringify(v);
      if (!rx(src, flags).test(s)) return false;
    }
  }
  if (spec.text && !anyMatch(spec.text, view.text ? [view.text] : [], flags)) return false;
  if (spec.any_text && !anyMatch(spec.any_text, view.anyText, flags)) return false;
  return true;
}

export const MATCH_FIELDS = ['kind', 'tool', 'command', 'command_all', 'cwd', 'args_text', 'args', 'text', 'any_text'];
