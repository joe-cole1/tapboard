#!/usr/bin/env bash
set -euo pipefail

# Living architecture rules; docs/architecture.md ("Architecture enforcement")
# describes each one. The checker reports the violated rule and path.

checker_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [[ -n "${TAPBOARD_ARCHITECTURE_ROOT:-}" ]]; then
  repository_root="$TAPBOARD_ARCHITECTURE_ROOT"
else
  repository_root="$(git rev-parse --show-toplevel)"
fi

if [[ ! -d "$repository_root" ]]; then
  printf 'architecture check root is not a directory: %s\n' "$repository_root" >&2
  exit 2
fi

cd "$repository_root"

violations=0

report() {
  printf 'architecture violation: %s\n' "$1" >&2
  violations=$((violations + 1))
}

active_repository_files() {
  if [[ -z "${TAPBOARD_ARCHITECTURE_ROOT:-}" ]]; then
    while IFS= read -r path; do
      [[ -f "$path" ]] && printf '%s\n' "$path"
    done < <(git ls-files --cached --others --exclude-standard)
    return
  fi

  find . -type f \
    -not -path './.git/*' \
    -not -path './node_modules/*' \
    -not -path './data/*' \
    -not -path './backups/*' \
    -print | sed 's#^\./##' | LC_ALL=C sort
}

# Batch grep across an array of files, printing matching file paths one per line.
batch_grep_files() {
  local flags="$1"
  local pattern="$2"
  shift 2
  if (($# == 0)); then
    return 0
  fi
  printf '%s\0' "$@" | xargs -0 -r grep "$flags" -- "$pattern" || true
}

sql_candidates=()
sqlite_candidates=()
crypto_candidates=()
activity_files=()
public_files=()
browser_boundary_files=()

while IFS= read -r file; do
  if [[ "$file" =~ ^src/.*\.(js|mjs|cjs|ts|mts|cts)$ ]]; then
    if ! [[ "$file" =~ ^src/infrastructure/database/(connection|migrations)\.ts$ ||
      "$file" =~ ^src/features/[^/]+/repository\.ts$ ||
      "$file" =~ ^src/features/[^/]+/repositories/[^/]+\.ts$ ]]; then
      sql_candidates+=("$file")
    fi

    if [[ "$file" != "src/infrastructure/database/connection.ts" ]]; then
      sqlite_candidates+=("$file")
    fi

    if [[ "$file" != "src/features/secrets/crypto.ts" ]]; then
      crypto_candidates+=("$file")
    fi

    if [[ "$file" =~ ^src/features/activity/ ]]; then
      activity_files+=("$file")
    fi
  elif [[ "$file" =~ ^public/.*\.(js|mjs|cjs|ts|mts|cts)$ ]]; then
    public_files+=("$file")
  fi

  if [[ "$file" =~ ^(src/shared|client)/.*\.([cm]?[jt]s|[jt]sx)$ ]]; then
    browser_boundary_files+=("$file")
  fi
done < <(active_repository_files)

# Requiring SQL whitespace after standalone keywords avoids treating common
# JavaScript methods such as cryptographic `.update(...)` as SQL.
while IFS= read -r sql_file; do
  [[ -n "$sql_file" ]] && report "[sql-ownership] raw SQL outside approved database ownership: $sql_file"
done < <(batch_grep_files -Eil '\b(SELECT|INSERT|UPDATE|PRAGMA)[[:space:]]+|\bDELETE[[:space:]]+FROM\b|\b(CREATE|ALTER|DROP)[[:space:]]+TABLE\b' ${sql_candidates[@]+"${sql_candidates[@]}"})

while IFS= read -r database_file; do
  [[ -n "$database_file" ]] && report "[sqlite-boundary] better-sqlite3 access or construction outside connection boundary: $database_file"
done < <(batch_grep_files -El 'better-sqlite3|new[[:space:]]+Database[[:space:]]*\(' ${sqlite_candidates[@]+"${sqlite_candidates[@]}"})

if ((${#public_files[@]} > 0)); then
  declare -A reported_browser=()
  while IFS= read -r match; do
    [[ -z "$match" ]] && continue
    browser_file="${match%%:*}"
    [[ -n "${reported_browser[$browser_file]:-}" ]] && continue
    raw_match="${match#*:}"
    specifier="${raw_match#*[\'\"]}"
    specifier="${specifier%[\'\"]}"

    case "$specifier" in
      ./*|../*)
        normalized_specifier="$(realpath -m --relative-to=. -- "$(dirname "$browser_file")/$specifier")"
        ;;
      src/*|/src/*)
        normalized_specifier="${specifier#/}"
        ;;
      *)
        continue
        ;;
    esac

    if [[ "$normalized_specifier" =~ ^src/(application|main|config)\.([cm]?[jt]s)$ ||
      "$normalized_specifier" =~ ^src/infrastructure/ ]]; then
      report "[browser-server] browser source imports server/infrastructure source: $browser_file"
      reported_browser["$browser_file"]=1
    fi
  done < <(printf '%s\0' "${public_files[@]}" | xargs -0 -r grep -EHo "(from|import)[[:space:]]*(\()?[[:space:]]*['\"][^'\"]+['\"]" || true)
fi

while IFS= read -r crypto_file; do
  [[ -n "$crypto_file" ]] && report "[secret-crypto] integration-secret encryption is outside its centralized owner: $crypto_file"
done < <(batch_grep_files -El '\b(createCipheriv|createDecipheriv)\b' ${crypto_candidates[@]+"${crypto_candidates[@]}"})

while IFS= read -r activity_file; do
  [[ -n "$activity_file" ]] && report "[activity-outbox] Activity must not depend on events or outbox: $activity_file"
done < <(batch_grep_files -Eil "(from|import)[[:space:]]*(\()?[[:space:]]*['\"][^'\"]*/(events|outbox)/" ${activity_files[@]+"${activity_files[@]}"})

# Verifying every import edge enforces both boundaries over the entire dependency graph.
if ! node "$checker_directory/check-browser-imports.ts" < <(
  if ((${#browser_boundary_files[@]} > 0)); then
    printf '%s\n' "${browser_boundary_files[@]}"
  fi
); then
  violations=$((violations + 1))
fi

if ((violations > 0)); then
  printf '%d architecture violation(s) found.\n' "$violations" >&2
  exit 1
fi

printf 'Architecture guardrails passed.\n'
