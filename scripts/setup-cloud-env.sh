#!/usr/bin/env bash
# Shared cloud environment bootstrap for Codex Cloud (Install script) and Claude Code Cloud
# (.claude/hooks/session-start.sh). Activates Node 24, persists PATH and Chromium configuration
# across agent subshells, and runs a lockfile-stamped `npm ci`.
set -euo pipefail

repo_root="${CLAUDE_PROJECT_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
cd "$repo_root"

node_major() {
  node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo none
}

find_nvm_dir() {
  for candidate in "${NVM_DIR:-}" "/opt/nvm" "$HOME/.nvm"; do
    if [[ -n "$candidate" && -s "$candidate/nvm.sh" ]]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  return 1
}

if [[ "$(node_major)" != "24" ]]; then
  if nvm_dir="$(find_nvm_dir)"; then
    export NVM_DIR="$nvm_dir"
    # nvm is not compatible with `set -eu`; check the result explicitly instead.
    set +eu
    # shellcheck disable=SC1091
    . "$NVM_DIR/nvm.sh" --no-use
    nvm use 24 >/dev/null 2>&1 || nvm install 24 >&2
    nvm alias default 24 >/dev/null 2>&1 || true
    set -eu
  fi

  if [[ "$(node_major)" != "24" ]]; then
    printf 'setup-cloud-env: Node 24 is required, but current node is %s.\n' "$(node -v 2>/dev/null || echo missing)" >&2
    exit 1
  fi
fi

node_bin_dir="$(dirname "$(command -v node)")"

detect_chromium() {
  if [[ -n "${TAPBOARD_E2E_CHROMIUM_PATH:-}" && -x "${TAPBOARD_E2E_CHROMIUM_PATH}" ]]; then
    printf '%s\n' "$TAPBOARD_E2E_CHROMIUM_PATH"
    return 0
  fi

  for candidate in \
    /opt/pw-browsers/chromium \
    /opt/pw-browsers/chromium-*/chrome-linux/chrome \
    "$HOME/.cache/ms-playwright"/chromium-*/chrome-linux/chrome \
    /usr/bin/chromium \
    /usr/bin/chromium-browser \
    /usr/bin/google-chrome; do
    if [[ -x "$candidate" ]]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  return 1
}

chromium_path="$(detect_chromium || true)"

# Persist a managed marker block in shell startup files without duplicating lines on reruns.
upsert_managed_block() {
  local target="$1"
  local content="$2"
  local start_marker="# >>> tapboard-cloud-env >>>"
  local end_marker="# <<< tapboard-cloud-env <<<"
  local tmp_file

  mkdir -p "$(dirname "$target")"
  tmp_file="$(mktemp)"

  if [[ -f "$target" ]]; then
    awk -v start="$start_marker" -v end="$end_marker" '
      $0 == start { skip = 1; next }
      $0 == end { skip = 0; next }
      !skip { print }
    ' "$target" >"$tmp_file"
  fi

  {
    printf '%s\n' "$start_marker"
    printf '%s\n' "$content"
    printf '%s\n' "$end_marker"
  } >>"$tmp_file"

  cat "$tmp_file" >"$target"
  rm -f "$tmp_file"
}

env_block="export PATH=\"$node_bin_dir:\$PATH\""
if [[ -n "$chromium_path" ]]; then
  env_block="$env_block"$'\n'"export TAPBOARD_E2E_CHROMIUM_PATH=\"$chromium_path\""
fi

# 1. Symlink Node 24 tools into /usr/local/bin when writable so non-login shells resolve Node 24.
if [[ -d /usr/local/bin && -w /usr/local/bin ]]; then
  for tool in node npm npx corepack; do
    if [[ -x "$node_bin_dir/$tool" ]]; then
      ln -sf "$node_bin_dir/$tool" "/usr/local/bin/$tool"
    fi
  done
fi

# 2. Persist profile-level environment exports for Codex Cloud and login shells.
if [[ -d /etc/profile.d && -w /etc/profile.d ]]; then
  printf '# Managed by scripts/setup-cloud-env.sh\n%s\n' "$env_block" >/etc/profile.d/tapboard-env.sh
fi

if [[ -n "$chromium_path" && -f /etc/environment && -w /etc/environment ]]; then
  tmp_env="$(mktemp)"
  grep -v '^TAPBOARD_E2E_CHROMIUM_PATH=' /etc/environment >"$tmp_env" || true
  printf 'TAPBOARD_E2E_CHROMIUM_PATH=%s\n' "$chromium_path" >>"$tmp_env"
  cat "$tmp_env" >/etc/environment
  rm -f "$tmp_env"
fi

if [[ -n "${HOME:-}" && -w "$HOME" ]]; then
  upsert_managed_block "$HOME/.bashrc" "$env_block"
  upsert_managed_block "$HOME/.profile" "$env_block"
fi

# 3. Persist idempotently to CLAUDE_ENV_FILE for Claude Code cloud sessions.
if [[ -n "${CLAUDE_ENV_FILE:-}" ]]; then
  upsert_managed_block "$CLAUDE_ENV_FILE" "$env_block"
fi

# 4. Install locked dependencies only when Node version or package-lock.json changed.
stamp="node_modules/.cloud-setup-stamp"
wanted="$(node -v) $(sha256sum package-lock.json | cut -d ' ' -f 1)"
if [[ ! -d node_modules || "$(cat "$stamp" 2>/dev/null || true)" != "$wanted" ]]; then
  npm ci --no-audit --no-fund >&2
  mkdir -p node_modules
  printf '%s\n' "$wanted" >"$stamp"
fi

if [[ -n "$chromium_path" ]]; then
  printf 'Node %s, locked npm dependencies, and Chromium (%s) are ready.\n' "$(node -v)" "$chromium_path"
else
  printf 'Node %s and locked npm dependencies are ready (no preinstalled Chromium detected).\n' "$(node -v)"
fi
