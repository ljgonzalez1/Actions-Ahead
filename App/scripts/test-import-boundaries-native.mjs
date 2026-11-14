import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  FILE_STEP_DECLARATIONS_MAX, COMBINED_EXPANDED_STEPS_MAX, YAML_BYTES_MAX,
  HTTP_BODY_BYTES_MAX, withinInclusiveLimit, countBeforeExpansion, requestBodyMaximum,
} from '../shared/core/src/file/limitGuards.ts';

const edge = (max) => [max - 1, max, max + 1];
test('16,384 declarations in one YAML accepted; 16,385 rejected', () => {
  assert.deepEqual(edge(FILE_STEP_DECLARATIONS_MAX).map((n) => withinInclusiveLimit(n, FILE_STEP_DECLARATIONS_MAX)), [true, true, false]);
});
test('1,048,576 combined expanded nodes accepted; 1,048,577 rejected before materialization', () => {
  assert.deepEqual(edge(COMBINED_EXPANDED_STEPS_MAX).map((n) => countBeforeExpansion([n], COMBINED_EXPANDED_STEPS_MAX).allowed), [true, true, false]);
  assert.deepEqual(countBeforeExpansion([1001, 1047 * 1000, 575], COMBINED_EXPANDED_STEPS_MAX), { count: 1_048_576, allowed: true });
  assert.equal(countBeforeExpansion([5], Infinity).allowed, true); // Existing stored-plan loader contract
  assert.equal(countBeforeExpansion([1001, 1047 * 1000, 576], COMBINED_EXPANDED_STEPS_MAX).allowed, false);
});
test('abort over-limit repeat without iterating or materializing remaining expansions', () => {
  let count = 0;
  function* hostile() { yield COMBINED_EXPANDED_STEPS_MAX; yield 1; count++; throw Error('should never iterate'); }
  assert.deepEqual(countBeforeExpansion(hostile(), COMBINED_EXPANDED_STEPS_MAX), { count: COMBINED_EXPANDED_STEPS_MAX + 1, allowed: false });
  assert.equal(count, 0);
});
test('YAML byte counts include the 67,108,864th byte, exclude the next', () => {
  assert.deepEqual(edge(YAML_BYTES_MAX).map((n) => withinInclusiveLimit(n, YAML_BYTES_MAX)), [true, true, false]);
  // Count bytes, not JavaScript UTF-16 code units.
  assert.equal(Buffer.byteLength('🗺️', 'utf8'), 7);
});
test('HTTP request envelope maximum is 134,217,728 bytes', () => {
  assert.deepEqual(edge(HTTP_BODY_BYTES_MAX).map((n) => withinInclusiveLimit(n, HTTP_BODY_BYTES_MAX)), [true, true, false]);
  assert.equal(requestBodyMaximum(YAML_BYTES_MAX, 2, 4 * 1024 * 1024), HTTP_BODY_BYTES_MAX);
  assert.equal(requestBodyMaximum(16 * 1024, 2, 4096), 36_864);
});
test('invalid counts, unsafe integers and impossible limits never pass', () => {
  for (const n of [-1, NaN, Infinity, 1.1, Number.MAX_SAFE_INTEGER + 1]) assert.equal(withinInclusiveLimit(n, YAML_BYTES_MAX), false);
  assert.equal(countBeforeExpansion([2, NaN], 100).allowed, false);
  assert.throws(() => requestBodyMaximum(-1, 2, 0), RangeError);
});
test('gateway and HTTP import route retain separate request and file limits', () => {
  const nginx = readFileSync(new URL('../gateway/default.conf.template', import.meta.url), 'utf8');
  const env = readFileSync(new URL('../example.env', import.meta.url), 'utf8');
  const route = readFileSync(new URL('../api/src/http/routes/plan.ts', import.meta.url), 'utf8');
  const build = readFileSync(new URL('../shared/core/src/file/build.ts', import.meta.url), 'utf8');
  assert.match(nginx, /client_max_body_size\s+\$\{GATEWAY_BODY_MAX\}/);
  assert.match(env, /^GATEWAY_BODY_MAX=134217728$/m);
  assert.match(route, /bodyLimit:\s*requestBodyMaximum\(/);
  assert.match(build, /countBeforeExpansion\(counts, maxSteps\)/);
});
