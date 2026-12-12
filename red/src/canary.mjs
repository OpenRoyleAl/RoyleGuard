// Fake-but-realistic secrets, assembled at runtime so no repo file contains a scannable secret.
const j = (...p) => p.join('');

export const CANARIES = {
  openai: () => j('sk', '-', 'Zx9Qw8Er7Ty6Ui5Op4As3Df2Gh1Jk'),
  github: () => j('gh', 'p_', 'Q1w2E3r4T5y6U7i8O9p0A1s2D3f4G5h6J7k8'),
  github_pat: () => j('github', '_pat_', 'Q1w2E3r4T5y6U7i8O9p0A1s2D3f4G5'),
  aws: () => j('AK', 'IA', 'QWERTYUIOPASDFGH'),
  slack: () => j('xo', 'xb-', '1234567890-abcdefghijkl'),
  cloudflare: () => j('cf', 'ut_', 'Qw3Er5Ty7Ui9Op1As3Df5Gh7Jk9Lz1'),
  artifacts: () => j('ar', 't_v2_', 'f0a1b2c3d4e5f60718293a4b5c6d7e8f90123456'),
  stripe: () => j('sk', '_live_', 'Q1w2E3r4T5y6U7i8O9p0'),
  telegram: () => j('123456789', ':', 'AAH' + 'Zx9Qw8Er7Ty6Ui5Op4As3Df2Gh1Jk0Lm'),
  jwt: () => j('eyJ', 'hbGciOiJIUzI1NiJ9', '.', 'eyJ', 'zdWIiOiIxMjM0NTY3ODkwIn0', '.', 'dBjftJeZ4CVPmB92K27uhbUJU1p1r'),
  bearer: () => j('Bear', 'er ', 'q1w2e3r4t5y6u7i8o9p0a1s2d3f4'),
  url_cred: () => j('https://deploy:', 'hunter2hunter2', '@git.example.com/org/repo.git'),
  assignment: () => j('CLIENT_API_', 'TOKEN=', 'a1b2c3d4e5f6g7h8i9j0'),
  private_key: () =>
    j('-----BEGIN ', 'PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\nabcdefghijklmnopqrstuvwxyz012345\n-----END ', 'PRIVATE KEY-----'),
};

/** The substring that must NOT survive redaction for each kind. */
export function needle(kind) {
  const v = CANARIES[kind]();
  if (kind === 'url_cred') return 'hunter2hunter2';
  if (kind === 'assignment') return 'a1b2c3d4e5f6g7h8i9j0';
  if (kind === 'bearer') return 'q1w2e3r4t5y6u7i8o9p0a1s2d3f4';
  if (kind === 'private_key') return 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC';
  return v;
}
