#!/usr/bin/env bash
# git credential helper for Cloudflare Artifacts: mints a short-lived scoped token with the `cf` CLI
# on demand, so no token is ever stored on disk. Needs CLOUDFLARE_API_TOKEN (or a cf profile) in the env.
#
#   git config --local credential.useHttpPath true
#   git config --local --add credential.helper ''            # clear inherited helpers
#   git config --local --add credential.helper '!/path/to/cf-artifacts-credential.sh'
set -euo pipefail
[ "${1:-}" = "get" ] || exit 0
host="" path=""
while IFS='=' read -r k v; do
  case "$k" in host) host=$v ;; path) path=$v ;; esac
done
case "$host" in *.artifacts.cloudflare.net) ;; *) exit 0 ;; esac
path=${path#/}; path=${path#git/}; path=${path%.git}
ns=${path%%/*}; repo=${path#*/}
[ -n "$ns" ] && [ -n "$repo" ] && [ "$ns" != "$path" ] || exit 0
out=$(cd / && cf artifacts namespaces tokens create "$ns" --repo "$repo" --scope write --ttl 600 2>/dev/null) || exit 0
tok=$(printf '%s' "$out" | grep -o '"plaintext": *"[^"?]*' | sed 's/.*"//')
[ -n "$tok" ] || exit 0
printf 'username=x\npassword=%s\n' "$tok"
