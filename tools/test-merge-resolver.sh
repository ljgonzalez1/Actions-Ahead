#!/usr/bin/env bash
# Self-test using an entirely disposable Git repository, no network or npm required.
set -Eeuo pipefail
script=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/resolve-master-merge.sh
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
repo="$root/repo"
mkdir -p "$repo/App"
git -C "$repo" init -q -b master
git -C "$repo" config user.name 'Merge test'
git -C "$repo" config user.email test@example.invalid
printf 'base\n' > "$repo/App/conflict.txt"
printf 'base\n' > "$repo/App/deleted-by-source.txt"
printf 'base\n' > "$repo/App/deleted-by-master.txt"
git -C "$repo" add -A
git -C "$repo" commit -qm 'base'
git -C "$repo" branch feature
git -C "$repo" switch -q master
printf 'master\n' > "$repo/App/conflict.txt"
printf 'master add\n' > "$repo/App/both-added.txt"
printf 'master edit\n' > "$repo/App/deleted-by-source.txt"
rm "$repo/App/deleted-by-master.txt"
printf 'keep master addition\n' > "$repo/App/master-only.txt"
git -C "$repo" add -A
git -C "$repo" commit -qm 'master'
git -C "$repo" switch -q feature
printf 'feature\n' > "$repo/App/conflict.txt"
printf 'feature add\n' > "$repo/App/both-added.txt"
rm "$repo/App/deleted-by-source.txt"
printf 'feature edit\n' > "$repo/App/deleted-by-master.txt"
git -C "$repo" add -A
git -C "$repo" commit -qm 'feature'

manual_code=0
(cd "$repo" && bash "$script" --source feature --target master --manual \
  --name merge/manual --directory "$root/manual") > "$root/manual.log" 2>&1 || manual_code=$?
[[ "$manual_code" -eq 3 ]] || { cat "$root/manual.log"; echo 'Manual conflict detection failed' >&2; exit 1; }
[[ -n "$(git -C "$root/manual" diff --name-only --diff-filter=U)" ]] || exit 1

(cd "$repo" && bash "$script" --source feature --target master --prefer-source \
  --name merge/auto --directory "$root/auto") > "$root/auto.log" 2>&1 || { cat "$root/auto.log"; exit 1; }
[[ -z "$(git -C "$root/auto" diff --name-only --diff-filter=U)" ]]
[[ "$(cat "$root/auto/App/conflict.txt")" == 'feature' ]]
[[ "$(cat "$root/auto/App/both-added.txt")" == 'feature add' ]]
[[ "$(cat "$root/auto/App/deleted-by-master.txt")" == 'feature edit' ]]
[[ ! -e "$root/auto/App/deleted-by-source.txt" ]]
[[ "$(cat "$root/auto/App/master-only.txt")" == 'keep master addition' ]]
[[ "$(git -C "$repo" symbolic-ref --short HEAD)" == 'feature' ]]
[[ "$(git -C "$repo" rev-parse master)" != "$(git -C "$repo" rev-parse feature)" ]] || exit 1
[[ -e "$root/auto/.merge-resolution-report.txt" ]]
# Confirm the resulting branch can be committed and then fast-forwarded onto master.
git -C "$root/auto" -c user.name='Merge test' -c user.email=test@example.invalid commit -qm 'merge fixture'
git -C "$repo" switch -q master
git -C "$repo" merge --ff-only -q merge/auto
[[ "$(cat "$repo/App/conflict.txt")" == 'feature' ]]
echo 'PASS: manual conflicts, source preference, additions, deletions, isolation, merge commit, fast-forward.'
