#!/bin/sh
set -eu

output=${1:?Usage: sh qa/prove-gate.sh EVIDENCE_DIRECTORY}
mkdir -p "$output"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
# Build a throwaway copy of the same committed sources with a deliberately red test.
git archive HEAD | tar -x -C "$work"
cat > "$work/shared/core/test/intentional-docker-failure.test.ts" <<'TEST'
import { expect, it } from 'vitest';
it('QA_TEST_GATE_INTENTIONAL_FAILURE', () => expect(1).toBe(0));
TEST
for service in api web; do
  image="action-plan-gate-$service:$(basename "$work" | tr '[:upper:]' '[:lower:]')"
  log="$output/$service-gate.log"
  if docker build --progress=plain --target app -f "$work/$service/Dockerfile" -t "$image" "$work" > "$log" 2>&1; then
    docker image rm "$image"
    printf '%s produced an image with a failed test.\n' "$service" >&2
    exit 1
  fi
  grep -q 'QA_TEST_GATE_INTENTIONAL_FAILURE' "$log" || { cat "$log"; exit 1; }
  if docker image inspect "$image" >/dev/null 2>&1; then
    printf '%s image exists after test failure.\n' "$service" >&2
    exit 1
  fi
  printf '%s image blocked by the failing test.\n' "$service"
done
