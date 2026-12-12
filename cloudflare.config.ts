// Royle Guard: static auditor site + API (Blue gate, Red grader). Deploy with `cf deploy`.
// The Cloudflare account comes from the active cf profile (`--profile openroyleal`), never from this file.
import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "royle-guard",
    compatibilityDate: "2026-12-01",
    entrypoint: "worker/index.mjs",
    workersDev: false,
    observability: { enabled: true },
    // The auditor site is served from this directory; .assetsignore keeps code and docs out.
    assets: { runWorkerFirst: ["/api/*"] },
    domains: ["guard.openroyleal.com"],
    env: {
      ASSETS: bindings.assets(),
      // Clef 2 (@cf/cloudflare/clef-2) is the semantic decision engine.
      AI: bindings.ai({}),
      // Private, client and project rules live in Agent Memory, not in a growing config file.
      MEMORY: bindings.agentMemory({ namespace: "royle-guard" }),
      // Bearer token for /api/* (uploaded at deploy with --secrets-file; never in the repo).
      ROYLE_API_TOKEN: bindings.secret(),
    },
  },
});
