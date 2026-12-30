#!/usr/bin/env bash
# Deterministic, quiet 3-tier validation wrapper for AI agents and local preflight.
# Delegates orchestration and report parsing to scripts/agent-check.ts on Node 24.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

node_major() {
  node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo none
}

# Prefer an installed Node 24 binary without paying full nvm.sh startup overhead.
if [[ "$(node_major)" != "24" ]]; then
  for nvm_root in "${NVM_DIR:-}" "/opt/nvm" "$HOME/.nvm"; do
    [[ -n "$nvm_root" && -d "$nvm_root/versions/node" ]] || continue
    latest_v24="$(ls -1d "$nvm_root/versions/node"/v24.* 2>/dev/null | sort -V | tail -n 1 || true)"
    if [[ -n "$latest_v24" && -x "$latest_v24/bin/node" ]]; then
      export PATH="$latest_v24/bin:$PATH"
      break
    fi
  done
fi

exec node "$repo_root/scripts/agent-check.ts" "$@"
