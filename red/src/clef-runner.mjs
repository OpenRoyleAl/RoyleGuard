// Node-side Clef 2 runner over the Workers AI REST API, for `royle-red --mode clef`
// and `royle-blue decide`. Credentials come from the environment and are never printed.
//   CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN (or ROYLE_CF_ACCOUNT_ID / ROYLE_CF_API_TOKEN)
import { CLEF_MODEL } from '../../blue/src/clef.mjs';

export function restRunner(env = process.env, fetchImpl = fetch) {
  const accountId = env.ROYLE_CF_ACCOUNT_ID || env.CLOUDFLARE_ACCOUNT_ID;
  const token = env.ROYLE_CF_API_TOKEN || env.CLOUDFLARE_API_TOKEN;
  if (!accountId || !token) return null;
  return async (input) => {
    const res = await fetchImpl(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${CLEF_MODEL}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    if (!res.ok) throw new Error(`workers-ai ${res.status}`);
    const j = await res.json();
    if (j.success === false) throw new Error(`workers-ai: ${(j.errors || []).map((e) => e.message).join('; ') || 'failed'}`);
    return j;
  };
}
