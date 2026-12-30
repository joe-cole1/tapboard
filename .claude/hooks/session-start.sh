#!/bin/bash
# Prepares Claude Code cloud sessions (claude.ai/code) by delegating to the shared cloud bootstrap.
# Does nothing outside remote Claude Code sessions.
set -euo pipefail

if [ "${CLAUDE_CODE_REMOTE:-}" != "true" ]; then
  exit 0
fi

repo_root="${CLAUDE_PROJECT_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
exec bash "$repo_root/scripts/setup-cloud-env.sh"
