import { defineConfig } from "vite";
import { cloudflare } from "@cloudflare/vite-plugin";

// Build settings only; bindings and routes live in cloudflare.config.ts.
// The auditor site is staged into .site/ by scripts/stage-site.mjs (the same file set .assetsignore
// published before the Worker was added) and served byte for byte as public assets. The client
// entry is an empty module so Vite never treats index.html as an app and never rewrites the site.
export default defineConfig({
  publicDir: ".site",
  build: { emptyOutDir: true, rollupOptions: { input: "scripts/empty-client.mjs" } },
  plugins: [cloudflare()],
});
