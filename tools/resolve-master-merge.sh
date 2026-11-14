#!/usr/bin/env bash
# Resolve a three-way merge in a separate worktree without touching current branches.
set -Eeuo pipefail

usage() {
  cat <<'HELP'
Usage: tools/resolve-master-merge.sh [OPTIONS]

Prepare a reviewable integration branch based on SOURCE and merge TARGET into
it. Git handles all non-conflicting changes normally. For conflicting paths,
--prefer-source keeps the SOURCE-side version (or deletion). No commit, push,
or modification of the original checkout occurs.

Options:
  --source REF       Source branch/ref (default: v0.8.2-beta.2)
  --target REF       Target branch/ref (default: origin/master)
  --name NAME        New local integration branch name
  --directory PATH   New worktree directory outside the repository
  --prefer-source    Resolve remaining conflicts in favor of SOURCE
  --manual           Leave unresolved conflicts for manual review (default)
  --verify           Run npm ci, typecheck, test:dev, coverage:dev, check:docs, build
  --verify-docker    Also run isolated Docker QA after --verify
  -h, --help         Show help

IMPORTANT: Run `git fetch origin` yourself first, if needed. Resolve security-
critical conflicting changes after reviewing the report and before committing.
HELP
}

source_ref='v0.8.2-beta.2'
target_ref='origin/master'
branch_name=''
worktree_dir=''
mode='manual'
verify=0
verify_docker=0
while (($#)); do
  case "$1" in
    --source) [[ $# -ge 2 ]] || { echo 'Missing --source value' >&2; exit 2; }; source_ref=$2; shift 2 ;;
    --target) [[ $# -ge 2 ]] || { echo 'Missing --target value' >&2; exit 2; }; target_ref=$2; shift 2 ;;
    --name) [[ $# -ge 2 ]] || { echo 'Missing --name value' >&2; exit 2; }; branch_name=$2; shift 2 ;;
    --directory) [[ $# -ge 2 ]] || { echo 'Missing --directory value' >&2; exit 2; }; worktree_dir=$2; shift 2 ;;
    --prefer-source) mode='source'; shift ;;
    --manual) mode='manual'; shift ;;
    --verify) verify=1; shift ;;
    --verify-docker) verify=1; verify_docker=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

repo_root=$(git rev-parse --show-toplevel 2>/dev/null) || {
  echo 'Error: run from a Git worktree (the ZIP alone has no Git history).' >&2
  exit 2
}
repo_root=$(cd "$repo_root" && pwd -P)
if [[ -n "$(git -C "$repo_root" status --porcelain --untracked-files=no)" ]]; then
  echo 'Error: commit or stash tracked changes before resolving the merge.' >&2
  exit 2
fi

source_sha=$(git -C "$repo_root" rev-parse --verify "${source_ref}^{commit}" 2>/dev/null) || {
  echo "Source ref not found: $source_ref (fetch it first)." >&2
  exit 2
}
target_sha=$(git -C "$repo_root" rev-parse --verify "${target_ref}^{commit}" 2>/dev/null) || {
  echo "Target ref not found: $target_ref (fetch it first)." >&2
  exit 2
}
if [[ "$source_sha" == "$target_sha" ]]; then
  echo 'Source and target already point to the same commit.'
  exit 0
fi

stamp=$(date -u +%Y%m%dT%H%M%SZ)
source_slug=${source_ref//[^[:alnum:]._-]/-}
target_slug=${target_ref//[^[:alnum:]._-]/-}
if [[ -z "$branch_name" ]]; then
  branch_name="merge/${source_slug}-with-${target_slug}-${stamp}"
fi
if [[ -z "$worktree_dir" ]]; then
  worktree_dir="$(dirname "$repo_root")/${source_slug}-merge-${target_slug}-${stamp}"
fi
[[ ! -e "$worktree_dir" ]] || { echo "Worktree path already exists: $worktree_dir" >&2; exit 2; }
if git -C "$repo_root" show-ref --verify --quiet "refs/heads/$branch_name"; then
  echo "Integration branch already exists: $branch_name" >&2
  exit 2
fi

printf 'Base checkout: %s\nSource: %s (%s)\nTarget: %s (%s)\n' \
  "$repo_root" "$source_ref" "$source_sha" "$target_ref" "$target_sha"
git -C "$repo_root" worktree add -b "$branch_name" "$worktree_dir" "$source_sha"
worktree_dir=$(cd "$worktree_dir" && pwd -P)
report="$worktree_dir/.merge-resolution-report.txt"
{
  printf 'Merge integration report\nGenerated: %s\n' "$(date -u --iso-8601=seconds)"
  printf 'Source: %s\nSource SHA: %s\nTarget: %s\nTarget SHA: %s\n' \
    "$source_ref" "$source_sha" "$target_ref" "$target_sha"
  printf 'Integration branch: %s\nWorktree: %s\nStrategy: %s\n' \
    "$branch_name" "$worktree_dir" "$mode"
  printf 'Merge base:\n'
  git -C "$repo_root" merge-base "$source_sha" "$target_sha" || true
} > "$report"

# --no-commit makes every resolution reviewable; -X ours affects only
# overlapping textual hunks, not unrelated changes from TARGET.
merge_rc=0
merge_options=(--no-ff --no-commit)
if [[ "$mode" == 'source' ]]; then merge_options+=(-X ours); fi
git -C "$worktree_dir" merge "${merge_options[@]}" "$target_sha" \
  >> "$report" 2>&1 || merge_rc=$?

if [[ ! -f "$worktree_dir/.git" ]] && [[ ! -d "$worktree_dir/.git" ]]; then
  # Worktree uses a .git pointer file; this is a safeguard, not a failure.
  echo 'Unexpected worktree metadata missing' >&2
  exit 1
fi

mapfile -d '' -t conflicts < <(git -C "$worktree_dir" diff --name-only --diff-filter=U -z)
printf '\nReported unresolved paths: %s\n' "${#conflicts[@]}" | tee -a "$report"
if ((${#conflicts[@]})); then
  printf 'Unmerged paths (prior to optional source preference):\n' >> "$report"
  printf '  %s\n' "${conflicts[@]}" >> "$report"
fi

if [[ "$mode" == 'source' ]]; then
  for path in "${conflicts[@]}"; do
    # Stage 2 is SOURCE; an absent stage 2 represents SOURCE deletion.
    if git -C "$worktree_dir" ls-files -u -- "$path" | awk '$3 == 2 { found=1 } END { exit(found ? 0 : 1) }'; then
      git -C "$worktree_dir" checkout --ours -- "$path" >/dev/null
      git -C "$worktree_dir" add -- "$path"
      printf 'Kept SOURCE: %s\n' "$path" >> "$report"
    else
      git -C "$worktree_dir" rm -f -- "$path" >/dev/null
      printf 'Kept SOURCE deletion: %s\n' "$path" >> "$report"
    fi
  done
fi

mapfile -d '' -t remaining < <(git -C "$worktree_dir" diff --name-only --diff-filter=U -z)
printf 'Remaining unmerged paths: %s\n' "${#remaining[@]}" | tee -a "$report"
if ((${#remaining[@]})); then
  printf 'Unresolved paths:\n' >> "$report"
  printf '  %s\n' "${remaining[@]}" >> "$report"
fi

if [[ ! -f "$worktree_dir/.git" ]]; then
  echo 'Invalid worktree.' >&2
  exit 1
fi
if ! git -C "$worktree_dir" diff --cached --check; then
  echo 'Merge contains whitespace errors; inspect before committing.' >&2
  exit 1
fi

printf '\nIntegration checkout: %s\nIntegration branch: %s\n' "$worktree_dir" "$branch_name"
printf 'Report: %s\n' "$report"
printf 'Changes staged by Git merge (summary):\n'
git -C "$worktree_dir" diff --cached --stat | tail -10

if ((${#remaining[@]})); then
  printf '\nUnresolved conflicts remain. Finish them manually in the worktree.\n' >&2
  printf 'Use: git -C "%s" status\n' "$worktree_dir" >&2
  exit 3
fi
if [[ "$merge_rc" -ne 0 && ! -f "$(git -C "$worktree_dir" rev-parse --git-path MERGE_HEAD)" ]]; then
  echo "Merge failed without an active merge state (exit $merge_rc)." >&2
  exit "$merge_rc"
fi

if ((verify)); then
  app="$worktree_dir/App"
  [[ -f "$app/package.json" ]] || { echo "Missing $app/package.json" >&2; exit 4; }
  (
    cd "$app"
    npm ci --no-fund --ignore-scripts
    npm run typecheck
    npm run test:dev
    npm run coverage:dev
    npm run check:docs
    npm run build
    if ((verify_docker)); then npm run qa:dev:docker:full; fi
  ) | tee -a "$report"
fi

cat <<DONE

Prepared merge result in $worktree_dir.
No commit or push was made. Review the report and changes first.
When verification is satisfactory, from the integration worktree:
  git status
  git diff --cached
  git commit -m 'merge: integrate master into $source_ref'
Then merge the reviewed integration branch into master from your main checkout.
DONE
