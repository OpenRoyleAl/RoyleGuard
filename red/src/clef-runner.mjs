// Node-side Clef 2 runner over the Workers AI REST API, for `royle-red --mode clef`
// and `royle-blue decide`. Credentials come from the environment and are never printed.
//   CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN (or ROYLE_CF_ACCOUNT_ID / ROYLE_CF_API_TOKEN)
//
// The call goes through the alfred-report AI Gateway, not straight to
// api.cloudflare.com: the gateway is the only place that records tokens, cached
// tokens and cost, and it returns a stored response for an identical check. A direct
// /ai/run is invisible spend — which is how Clef 2 ran until 2026-12-15.
import { CLEF_MODEL } from '../../blue/src/clef.mjs';

export const GATEWAY_ID = (env = process.env) => env.ROYLE_GATEWAY_ID || 'alfred-report';
export const CACHE_TTL = (env = process.env) => Math.max(60, Number(env.ROYLE_CACHE_TTL) || 300);

/** The gateway's REST route for a Workers AI model. */
export function gatewayUrl(accountId, model = CLEF_MODEL, env = process.env) {
  return `https://gateway.ai.cloudflare.com/v1/${accountId}/${GATEWAY_ID(env)}/workers-ai/${model}`;
}

export function restRunner(env = process.env, fetchImpl = fetch) {
  const accountId = env.ROYLE_CF_ACCOUNT_ID || env.CLOUDFLARE_ACCOUNT_ID;
  const token = env.ROYLE_CF_API_TOKEN || env.CLOUDFLARE_API_TOKEN;
  if (!accountId || !token) return null;
  return async (input, context = {}) => {
    const res = await fetchImpl(gatewayUrl(accountId, CLEF_MODEL, env), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        // Identical checks hit the gateway cache; volatile fields must not reach here.
        'cf-aig-cache-ttl': String(CACHE_TTL(env)),
        'cf-aig-metadata': JSON.stringify({
          app: 'royle-guard',
          layer: context.layer || 'red',
          ...(context.missionId ? { mission: String(context.missionId) } : {}),
        }),
      },
      body: JSON.stringify(input),
    });
    if (!res.ok) throw new Error(`workers-ai ${res.status}`);
    const j = await res.json();
    if (j.success === false) throw new Error(`workers-ai: ${(j.errors || []).map((e) => e.message).join('; ') || 'failed'}`);
    return j;
  };
}
