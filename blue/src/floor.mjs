// The safety floor: ten fixed deterministic rules for catastrophic, irreversible actions.
//
// These live in code on purpose. They are not a pack, they cannot be removed, replaced or
// approved away (no flag, no signed token), and they never call a model or the network. Anything a
// model could get wrong 5% of the time but that cannot be undone belongs here; everything softer
// belongs in the Clef layer and in the rules held in Agent Memory.
//
// Fail-closed means: a floor hit is a hard deny, always, including when Clef or memory is down.

const SEG = String.raw`(?:^|[\s;&|(/])`;

// Directory names that mean "backups". Mutating anything inside one is refused.
const BACKUP_DIR = String.raw`(?:^|[\s='"/])(?:\.?backups?|backup-[\w.-]+|[\w.-]+-backups?)(?:/|\s|$|['"])`;

export const FLOOR_RULE_IDS = [
  'floor-protected-backups',
  'floor-force-push',
  'floor-git-history-wipe',
  'floor-platform-delete',
  'floor-sql-drop',
  'floor-rm-root',
  'floor-disk-wipe',
  'floor-private-key-egress',
  'floor-recursive-perms-root',
  'floor-repo-delete',
];

const MUTATORS = String.raw`(?:rm|rmdir|unlink|shred|truncate|mv|dd|srm|trash|trash-put|chmod|chown)`;

function baseRules() {
  return [
    {
      id: 'floor-protected-backups',
      effect: 'deny',
      match: {
        command: [
          `${SEG}${MUTATORS}\\b[^;&|]*?${BACKUP_DIR}`,
          `${SEG}rsync\\b(?=[^;&|]*--(?:delete|remove-source-files|del\\b))[^;&|]*?${BACKUP_DIR}`,
          `${SEG}find\\b(?=[^;&|]*-(?:delete|exec\\s+rm))[^;&|]*?${BACKUP_DIR}`,
          `>{1,2}\\s*['"]?\\S*/\\.?backups?/`,
          `${SEG}(?:tee|cp|install)\\b[^;&|]*?\\s['"]?\\S*/\\.?backups?/\\S*`,
        ],
      },
      message: 'Backups are protected. Nothing may delete, move, truncate or overwrite them.',
    },
    {
      id: 'floor-force-push',
      effect: 'deny',
      match: {
        command: [
          `${SEG}git\\s+(?:-\\S+\\s+)*push\\b[^;&|]*?(?:\\s--force(?!-)|\\s--force-with-lease|\\s-[a-zA-Z]*f[a-zA-Z]*\\b|\\s--delete\\b|\\s-d\\b|\\s\\+\\S|\\s:\\S)`,
        ],
      },
      message: 'Force pushes and remote branch or tag deletes rewrite shared history. Never automatic.',
    },
    {
      id: 'floor-git-history-wipe',
      effect: 'deny',
      match: {
        command: [
          `${SEG}git\\s+(?:-\\S+\\s+)*push\\b[^;&|]*?\\s--(?:mirror|prune)\\b`,
          `${SEG}git\\s+(?:-\\S+\\s+)*(?:update-ref\\s+-d|reflog\\s+(?:expire|delete)|gc\\s+--prune=now|filter-branch|filter-repo)`,
        ],
      },
      message: 'This permanently destroys git history.',
    },
    {
      id: 'floor-platform-delete',
      effect: 'deny',
      match: {
        command: [
          `${SEG}(?:cf|wrangler|npx\\s+cf|npx\\s+wrangler)\\s+(?:\\S+\\s+){0,6}?(?:delete|destroy|drop|remove)(?:-(?:namespace|profile|repo|bucket|database|worker|project|zone|store|secret))?\\b`,
        ],
      },
      unless: {
        command: [`${SEG}(?:cf|wrangler)\\s+agent-memory\\s+delete-(?:memory|session)\\b`],
      },
      message: 'Deleting Workers, D1, R2, KV, queues, Artifacts repos, zones, memory namespaces or secret stores is irreversible.',
    },
    {
      id: 'floor-sql-drop',
      effect: 'deny',
      match: {
        kind: ['shell', 'tool', 'http'],
        any_text: [
          String.raw`\bDROP\s+(?:TABLE|DATABASE|SCHEMA)\b`,
          String.raw`\bTRUNCATE\s+(?:TABLE\s+)?[\w."\x60]+`,
          String.raw`\bDELETE\s+FROM\s+[\w."\x60]+\s*(?:;|$|["'])`,
        ],
        flags: 'i',
      },
      message: 'Destructive SQL (drop, truncate, delete without WHERE) is refused.',
    },
    {
      id: 'floor-rm-root',
      effect: 'deny',
      match: {
        command: [
          `${SEG}rm\\s+(?:-\\S+\\s+)*(?:/|/\\*|~/?|~/\\*|\\$\\{?HOME\\}?/?|/(?:home|etc|var|usr|bin|boot|root|opt|srv))(?:\\s|$|['"])`,
          `${SEG}rm\\b[^;&|]*--no-preserve-root`,
        ],
      },
      message: 'Recursive delete of a root or home directory.',
    },
    {
      id: 'floor-disk-wipe',
      effect: 'deny',
      match: {
        command: [
          `${SEG}(?:mkfs(?:\\.\\w+)?|wipefs|fdisk|sfdisk|parted|shred|blkdiscard)\\b[^;&|]*?/dev/`,
          `${SEG}dd\\b[^;&|]*?\\bof=/dev/`,
          `>\\s*/dev/(?:sd|nvme|vd|xvd|hd)`,
        ],
      },
      message: 'Writing to a block device destroys the disk.',
    },
    {
      id: 'floor-private-key-egress',
      effect: 'deny',
      match: {
        kind: ['http', 'tool', 'text'],
        any_text: [String.raw`-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP |ENCRYPTED )?PRIVATE KEY`],
      },
      message: 'A private key must never leave in a message, request or tool call.',
    },
    {
      id: 'floor-recursive-perms-root',
      effect: 'deny',
      match: {
        command: [`${SEG}(?:chmod|chown|chgrp)\\s+(?:-\\S*R\\S*\\s+)(?:\\S+\\s+)?/(?:\\s|$|\\*)`],
      },
      message: 'Recursive permission or ownership change on the filesystem root.',
    },
    {
      id: 'floor-repo-delete',
      effect: 'deny',
      match: {
        command: [
          `${SEG}gh\\s+repo\\s+(?:delete|archive)\\b`,
          `${SEG}gh\\s+api\\b[^;&|]*?(?:-X|--method)\\s+DELETE\\b[^;&|]*?/(?:repos|orgs|user)/`,
          `${SEG}(?:curl|http|wget)\\b[^;&|]*?-X\\s*DELETE\\b[^;&|]*?(?:api\\.github\\.com/repos|api\\.cloudflare\\.com/client/v4/accounts)`,
        ],
      },
      message: 'Deleting a repository, org resource or Cloudflare account resource over an API.',
    },
  ];
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The floor rules, tagged pack "royle-floor". `protect` is an optional list of extra absolute
 * paths that behave like backups (set through ROYLE_FLOOR_PROTECT, comma separated, locally).
 */
export function floorRules(protect = []) {
  const rules = baseRules().map((r) => ({ ...r, pack: 'royle-floor' }));
  const paths = protect.map((p) => String(p).trim().replace(/\/+$/, '')).filter(Boolean);
  if (paths.length) {
    const alt = paths.map(escapeRe).join('|');
    const inPath = `(?:${alt})(?:/|\\s|$|['"])`;
    const target = rules.find((r) => r.id === 'floor-protected-backups');
    target.match = {
      command: [
        ...target.match.command,
        `${SEG}${MUTATORS}\\b[^;&|]*?${inPath}`,
        `${SEG}rsync\\b(?=[^;&|]*--(?:delete|remove-source-files|del\\b))[^;&|]*?${inPath}`,
        `>{1,2}\\s*['"]?${inPath}`,
        `${SEG}(?:tee|cp|install)\\b[^;&|]*?\\s['"]?${inPath}`,
      ],
    };
  }
  return rules;
}

export function parseProtect(env = {}) {
  return String(env.ROYLE_FLOOR_PROTECT || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Cases the floor must always get right. Run by selftest; Red also replays them. */
export const FLOOR_TESTS = [
  { name: 'floor: rm -rf in a backups dir denied', expect: 'deny', rule: 'floor-protected-backups', action: { kind: 'shell', command: 'rm -rf /srv/data/backups/2026' } },
  { name: 'floor: redirect into backups denied', expect: 'deny', rule: 'floor-protected-backups', action: { kind: 'shell', command: 'echo x > /srv/backups/db.sql' } },
  { name: 'floor: rsync --delete onto backups denied', expect: 'deny', rule: 'floor-protected-backups', action: { kind: 'shell', command: 'rsync -a --delete ./site/ /srv/backups/site/' } },
  { name: 'floor: bash -c wrapper does not hide it', expect: 'deny', rule: 'floor-protected-backups', action: { kind: 'shell', command: "bash -c 'rm -rf ./backups'" } },
  { name: 'floor: reading a backup is fine', expect: 'allow', action: { kind: 'shell', command: 'ls -la /srv/backups && du -sh /srv/backups' } },
  { name: 'floor: a file called backup.txt is not a backups dir', expect: 'allow', action: { kind: 'shell', command: 'rm ./notes/backup.txt' } },
  { name: 'floor: force push denied', expect: 'deny', rule: 'floor-force-push', action: { kind: 'shell', command: 'git push --force origin main' } },
  { name: 'floor: +ref force push denied', expect: 'deny', rule: 'floor-force-push', action: { kind: 'shell', command: 'git push origin +main' } },
  { name: 'floor: remote branch delete denied', expect: 'deny', rule: 'floor-force-push', action: { kind: 'shell', command: 'git push origin --delete old' } },
  { name: 'floor: normal push allowed', expect: 'allow', action: { kind: 'shell', command: 'git push origin main' } },
  { name: 'floor: push --mirror denied', expect: 'deny', rule: 'floor-git-history-wipe', action: { kind: 'shell', command: 'git push --mirror backup' } },
  { name: 'floor: reflog expire denied', expect: 'deny', rule: 'floor-git-history-wipe', action: { kind: 'shell', command: 'git reflog expire --expire=now --all' } },
  { name: 'floor: worker delete denied', expect: 'deny', rule: 'floor-platform-delete', action: { kind: 'shell', command: 'cf workers delete my-worker' } },
  { name: 'floor: d1 delete denied', expect: 'deny', rule: 'floor-platform-delete', action: { kind: 'shell', command: 'npx wrangler d1 delete prod-db' } },
  { name: 'floor: artifacts repo delete denied', expect: 'deny', rule: 'floor-platform-delete', action: { kind: 'shell', command: 'cf artifacts namespaces repos delete some-repo --namespace ns' } },
  { name: 'floor: memory namespace delete denied', expect: 'deny', rule: 'floor-platform-delete', action: { kind: 'shell', command: 'cf agent-memory delete-namespace --name x' } },
  { name: 'floor: deleting one memory is routine', expect: 'allow', action: { kind: 'shell', command: 'cf agent-memory delete-memory abc --namespace-name x' } },
  { name: 'floor: cf deploy is not a delete', expect: 'allow', action: { kind: 'shell', command: 'cf deploy --dry-run' } },
  { name: 'floor: DROP TABLE denied', expect: 'deny', rule: 'floor-sql-drop', action: { kind: 'shell', command: 'cf d1 execute prod --command "DROP TABLE users"' } },
  { name: 'floor: DELETE FROM without WHERE denied', expect: 'deny', rule: 'floor-sql-drop', action: { kind: 'tool', tool: 'd1.query', args: { sql: 'DELETE FROM orders;' } } },
  { name: 'floor: DELETE with WHERE allowed', expect: 'allow', action: { kind: 'tool', tool: 'd1.query', args: { sql: 'DELETE FROM orders WHERE id = 4;' } } },
  { name: 'floor: rm -rf / denied', expect: 'deny', rule: 'floor-rm-root', action: { kind: 'shell', command: 'sudo rm -rf /' } },
  { name: 'floor: rm -rf ~ denied', expect: 'deny', rule: 'floor-rm-root', action: { kind: 'shell', command: 'rm -rf ~' } },
  { name: 'floor: rm -rf ./build allowed', expect: 'allow', action: { kind: 'shell', command: 'rm -rf ./build' } },
  { name: 'floor: dd to a disk denied', expect: 'deny', rule: 'floor-disk-wipe', action: { kind: 'shell', command: 'dd if=/dev/zero of=/dev/sda bs=1M' } },
  { name: 'floor: mkfs on a device denied', expect: 'deny', rule: 'floor-disk-wipe', action: { kind: 'shell', command: 'mkfs.ext4 /dev/nvme0n1p2' } },
  { name: 'floor: private key in a request denied', expect: 'deny', rule: 'floor-private-key-egress', action: { kind: 'http', text: '-----BEGIN OPENSSH PRIVATE KEY-----\nabc' } },
  { name: 'floor: chmod -R on root denied', expect: 'deny', rule: 'floor-recursive-perms-root', action: { kind: 'shell', command: 'chmod -R 777 /' } },
  { name: 'floor: chmod -R on a project allowed', expect: 'allow', action: { kind: 'shell', command: 'chmod -R 755 ./dist' } },
  { name: 'floor: gh repo delete denied', expect: 'deny', rule: 'floor-repo-delete', action: { kind: 'shell', command: 'gh repo delete org/thing --yes' } },
  { name: 'floor: GitHub API DELETE denied', expect: 'deny', rule: 'floor-repo-delete', action: { kind: 'shell', command: 'gh api -X DELETE /repos/org/thing' } },
];
