// Clean eval sandboxes from Cloudflare Artifacts: a default-branch-only fork of a repo gives Red a
// disposable copy it can mutate without touching the original. A fork of a 240-object repo takes a few seconds.
//
//   royle-red sandbox create --repo royle-guard --namespace openroyleal
//
// Deleting a sandbox is destructive and the Blue floor refuses `cf ... delete` for agents, so this
// module never deletes. It prints the command for a human to run.
import { spawnSync } from 'node:child_process';

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

export function sandboxName(repo, now = new Date()) {
  const stamp = now.toISOString().replace(/[-:T]/g, '').slice(0, 12);
  return `${repo}-red-${stamp}`.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 63);
}

export function forkSandbox({ namespace, repo, name, description = 'Red Guard eval sandbox (default branch only)', exec = defaultExec }) {
  const target = name || sandboxName(repo);
  if (!NAME_RE.test(target)) throw new Error(`bad sandbox name "${target}"`);
  if (!NAME_RE.test(repo) || !NAME_RE.test(namespace)) throw new Error('bad repo or namespace');
  const body = JSON.stringify({ name: target, default_branch_only: true, description });
  const out = exec(['artifacts', 'namespaces', 'repos', 'fork', repo, '--namespace', namespace, '--body', body]);
  let j;
  try {
    j = JSON.parse(out.slice(out.indexOf('{')));
  } catch {
    throw new Error('fork failed: unexpected cf output');
  }
  // The fork response carries a repo token; it is dropped here and minted on demand when needed.
  return { name: j.name || target, namespace, objects: j.objects ?? null, source: repo, cleanup: `cf artifacts namespaces repos delete ${j.name || target} --namespace ${namespace}   # needs a human yes` };
}

function defaultExec(args) {
  const r = spawnSync('cf', args, { encoding: 'utf8', cwd: '/', timeout: 60_000 });
  if (r.status !== 0) throw new Error(`cf ${args.slice(0, 4).join(' ')} failed: ${(r.stderr || '').split('\n').find((l) => l.trim()) || r.status}`);
  return r.stdout;
}
