#!/bin/sh
set -eu

image=${1:?Usage: sh qa/repeat.sh QA_IMAGE EVIDENCE_DIRECTORY}
output=${2:?Usage: sh qa/repeat.sh QA_IMAGE EVIDENCE_DIRECTORY}
mkdir -p "$output"
output=$(cd "$output" && pwd)

run_case() {
  name=$1
  mkdir -p "$output/$name"
  docker run --rm --entrypoint sh \
    --mount "type=bind,src=$output/$name,dst=/evidence" -e QA_RESULTS_DIR=/evidence \
    "$image" -c 'npm run typecheck && npm test && npm run test:docker' \
    > "$output/$name/runner.log" 2>&1 || {
      cat "$output/$name/runner.log"
      return 1
    }
  printf 'Passed %s\n' "$name"
}

run_case consecutive
run_case parallel-one &
first=$!
run_case parallel-two &
second=$!
first_result=0
second_result=0
wait "$first" || first_result=$?
wait "$second" || second_result=$?
[ "$first_result" -eq 0 ] && [ "$second_result" -eq 0 ]
