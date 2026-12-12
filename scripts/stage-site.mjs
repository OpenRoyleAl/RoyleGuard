// Copy exactly the files .assetsignore leaves published into .site/, so the build serves the
// same static site as before the Worker was added.
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const out = join(root, '.site');
const ignore = readFileSync(join(root, '.assetsignore'), 'utf8')
  .split('\n')
  .map((s) => s.trim())
  .filter((s) => s && !s.startsWith('#'));
// Build machinery that must never be published, whatever .assetsignore says.
const always = new Set(['.site', 'vite-root', 'dist', 'cloudflare.config.ts', 'vite.config.mjs', 'package-lock.json', 'scripts', 'integrations', 'node_modules']);

const globToRe = (g) => new RegExp(`^${g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}$`);
const ignored = (rel) => ignore.some((p) => (p.includes('*') ? globToRe(p).test(rel.split('/').pop()) : rel === p || rel.startsWith(`${p}/`)));

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

let count = 0;
function walk(rel = '') {
  for (const name of readdirSync(join(root, rel))) {
    const r = rel ? `${rel}/${name}` : name;
    if (!rel && always.has(name)) continue;
    if (ignored(r)) continue;
    if (statSync(join(root, r)).isDirectory()) walk(r);
    else {
      mkdirSync(join(out, rel), { recursive: true });
      cpSync(join(root, r), join(out, r));
      count++;
    }
  }
}
walk();
console.log(`staged ${count} files into .site/`);
