// Repo and target conflict locking, the pure half: which targets does an action touch, and does
// someone else hold a lock on any of them? No fs, no network, no model, zero tokens.
//
// Two agents editing one repo, deploying one Worker, or pushing one branch at the same time is how
// work gets clobbered. A lock is a small record { target, owner, expires, note }. The engine turns
// a conflict into a gate on scope "lock-override" (token-only, so an agent cannot wave it through).
import { commandVariants } from './match.mjs';

export const LOCK_SCOPE = 'lock-override';

const SEG = String.raw`(?:^|[\s;&|(/])`;

const MUTATING_CMD = [
  new RegExp(`${SEG}git\\s+(?:-\\S+\\s+)*(?:add|commit|push|pull|merge|rebase|reset|checkout|switch|cherry-pick|revert|stash|apply|am|tag|branch|rm|mv|restore|clean|submodule|worktree|fetch\\s+--prune)\\b`, 'i'),
  new RegExp(`${SEG}(?:cf|wrangler)\\s+(?:\\S+\\s+){0,6}?(?:deploy|publish|rollback|create|put|set|update|delete|remove|execute|migrations?|secret|bulk|upload|import|fork|remember|ingest)\\b`, 'i'),
  new RegExp(`${SEG}(?:npm|pnpm|yarn|bun)\\s+(?:install|i|ci|add|remove|uninstall|update|upgrade|publish|link)\\b`, 'i'),
  new RegExp(`${SEG}(?:rm|rmdir|mv|cp|touch|mkdir|ln|tee|truncate|chmod|chown|install|patch|dd|rsync|unzip|tar)\\b`, 'i'),
  new RegExp(`${SEG}(?:sed|perl)\\s+(?:-\\S+\\s+)*-[a-z]*i`, 'i'),
  new RegExp(`${SEG}(?:curl|http|wget)\\b[^;&|]*?(?:-X\\s*|--request\\s+)(?:POST|PUT|PATCH|DELETE)\\b`, 'i'),
  /(?:^|[^>&0-9])>{1,2}\s*[^&\s]/,
];

const MUTATING_TOOL = /(?:create|update|delete|remove|write|edit|patch|put|post|send|deploy|publish|insert|upsert|commit|push|merge|set|drop|exec|run|apply|rollback)/i;

export function isMutating(action) {
  if (!action) return false;
  if (action.kind === 'shell' || action.command) {
    for (const v of commandVariants(action.command || '')) for (const re of MUTATING_CMD) if (re.test(v)) return true;
    return false;
  }
  if (action.kind === 'http') return !/^(?:GET|HEAD|OPTIONS)$/i.test(action.method || 'GET');
  if (action.kind === 'tool') return MUTATING_TOOL.test(action.tool || '');
  return false;
}

const CF_SERVICES = ['workers', 'd1', 'r2', 'kv', 'queues', 'artifacts', 'agent-memory', 'secrets-store', 'vectorize', 'hyperdrive', 'pages', 'dns', 'zones', 'workflows'];

function firstPositional(words, from) {
  for (let i = from; i < words.length; i++) {
    const w = words[i];
    if (!w || w.startsWith('-')) {
      if (/^--(?:name|database|bucket|namespace|namespace-name|repo|worker|project)$/.test(w) && words[i + 1]) return words[i + 1];
      continue;
    }
    return w;
  }
  return null;
}

/** Every lockable target an action touches. Keys are stable strings, e.g. repo:/path or cf:d1:prod. */
export function targetsOf(action) {
  const out = new Map();
  const add = (key, label) => out.set(key, label || key);
  if (!action) return [];
  for (const t of [].concat(action.target || [], action.targets || [])) add(String(t));
  const root = action.repo || action.cwd;
  const mutating = isMutating(action);

  if (action.kind === 'shell' || action.command) {
    for (const v of commandVariants(action.command || '')) {
      const words = v.trim().split(/\s+/);
      const bin = (words[0] || '').split('/').pop();
      if (bin === 'git') {
        const sub = words.slice(1).find((w) => !w.startsWith('-'));
        if (sub === 'push') {
          const rest = words.slice(words.indexOf('push') + 1).filter((w) => !w.startsWith('-'));
          const remote = rest[0] || 'origin';
          const branch = (rest[1] || '*').replace(/^\+/, '').split(':').pop();
          if (root) add(`push:${root}:${remote}:${branch}`, `git push ${remote} ${branch} from ${root}`);
        }
      }
      if (bin === 'cf' || bin === 'wrangler') {
        const svcIdx = words.findIndex((w, i) => i > 0 && CF_SERVICES.includes(w));
        if (svcIdx !== -1) {
          const svc = words[svcIdx];
          const verbIdx = words.findIndex((w, i) => i > svcIdx && !w.startsWith('-'));
          const res = firstPositional(words, (verbIdx === -1 ? svcIdx : verbIdx) + 1);
          add(res ? `cf:${svc}:${res}` : `cf:${svc}`);
        }
        if (/\b(?:deploy|publish|rollback)\b/.test(v)) {
          const name = /--name[= ]+([\w.-]+)/.exec(v)?.[1];
          add(`deploy:${name || root || 'cwd'}`);
        }
      }
    }
  }
  if (action.kind === 'tool' && action.args && typeof action.args === 'object') {
    for (const k of ['repo', 'worker', 'database', 'bucket', 'project', 'namespace', 'store']) {
      const v = action.args[k];
      if (typeof v === 'string' && v) add(`tool:${k}:${v}`);
    }
  }
  if (mutating && root && (action.kind === 'shell' || action.command)) add(`repo:${root}`, `repo ${root}`);
  return [...out.entries()].map(([key, label]) => ({ key, label }));
}

/**
 * Which held locks conflict with this action?
 *  held:  [{ target, owner, expires, note }]
 *  owner: who is asking (their own locks never conflict)
 * Only mutating actions conflict; reading while someone else works is fine.
 */
export function lockConflicts(action, { owner, held = [], now = Date.now() } = {}) {
  if (!held.length || !isMutating(action)) return [];
  const targets = targetsOf(action);
  const keys = new Set(targets.map((t) => t.key));
  const conflicts = [];
  for (const l of held) {
    if (!l || (l.expires && l.expires <= now)) continue;
    if (l.owner === owner) continue;
    // A repo lock also covers pushes made from inside that repo.
    const covers = keys.has(l.target) || (l.target.startsWith('repo:') && [...keys].some((k) => k.startsWith(`push:${l.target.slice(5)}:`)));
    if (covers) conflicts.push({ target: l.target, owner: l.owner, expires: l.expires || null, note: l.note || '' });
  }
  return conflicts;
}
