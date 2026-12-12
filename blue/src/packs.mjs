// Policy packs: plain JSON, validated on load, composable. File loading lives here;
// validation and composition are in compose.mjs so a Worker can use them without node:fs.
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compose, validatePack } from './compose.mjs';
import { parseProtect } from './floor.mjs';

export { compose, validatePack };

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_PACK_PATH = resolve(HERE, '..', 'packs', 'default.json');

export function loadPackFile(path) {
  const abs = resolve(path);
  if (!existsSync(abs)) throw new Error(`pack not found: ${path}`);
  let pack;
  try {
    pack = JSON.parse(readFileSync(abs, 'utf8'));
  } catch (e) {
    throw new Error(`pack ${path}: invalid JSON (${e.message})`);
  }
  validatePack(pack, path);
  pack.__path = abs;
  return pack;
}

/**
 * Resolve the pack list: the public default first, then --pack files, then ROYLE_BLUE_PACKS
 * (colon separated). Pass noDefault to skip the default pack.
 */
export function loadPolicy({ packPaths = [], noDefault = false, noFloor = false, env = process.env } = {}) {
  const paths = [];
  if (!noDefault) paths.push(DEFAULT_PACK_PATH);
  paths.push(...packPaths);
  if (env.ROYLE_BLUE_PACKS) paths.push(...env.ROYLE_BLUE_PACKS.split(':').filter(Boolean));
  const uniq = [...new Set(paths.map((p) => resolve(p)))];
  return compose(uniq.map(loadPackFile), { protect: parseProtect(env), floor: !noFloor });
}
