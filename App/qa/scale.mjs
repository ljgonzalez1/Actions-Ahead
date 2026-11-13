import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PLAN_LIMITS, YAML_PARTS } from '@plan/config';
import { evaluatePlan } from '@plan/core';
import { loadPlanDocument, loadPlanParts, loadPlanUpload, readPlanText } from '@plan/core/file';

const results = process.env.QA_RESULTS_DIR ?? 'qa-results';
const now = new Date('2026-11-10T12:00:00Z');
const uid = (value) => value.padEnd(64, 'x');
const plan = `plan: { uid: ${uid('scalePlan')}, title: Scale fixture, start: 2026-11-10 }\n`;
const line = `lines:\n  - id: SCALE\n    uid: ${uid('scaleLine')}\n    name: Scale\n    steps:\n`;
const format = 'format: 8\n';
const measure = [];

function steps(count, description = '') {
  return Array.from({ length: count }, (_, i) => {
    const requires = i % 5 ? `N${i - 1}` : 'none';
    return `      - { uid: ${uid(`scaleNode${i}x`)}, id: N${i}, title: Node ${i}, requires: ${requires}${description} }\n`;
  }).join('');
}

function sample(count, description = '') {
  const yaml = format + plan + line + steps(count, description);
  const start = performance.now();
  const read = readPlanText(yaml);
  assert.ok(read.doc);
  const parsed = performance.now();
  const loaded = loadPlanDocument(read.doc, { now });
  assert.equal(loaded.ok, true, JSON.stringify(loaded.issues.slice(0, 4)));
  assert.equal(loaded.definition.tasks.length, count);
  const compiled = performance.now();
  const evaluation = evaluatePlan(loaded.plan, {}, now);
  assert.equal(Object.keys(evaluation.nodes).length, count + 1);
  const evaluated = performance.now();
  measure.push({
    count, bytes: Buffer.byteLength(yaml),
    parseAndNormalizeMs: parsed - start,
    validateAndCompileMs: compiled - parsed,
    evaluateMs: evaluated - compiled,
    maxRssKiB: process.resourceUsage().maxRSS,
  });
}

function checkFileLimit() {
  const count = YAML_PARTS.declarationsPerFile;
  assert.equal(count, 16_384);
  const yaml = format + plan + line + steps(count);
  const atLimit = loadPlanUpload(yaml, null, { now });
  assert.equal(atLimit.ok, true, JSON.stringify(atLimit.issues.slice(0, 4)));
  assert.equal(atLimit.definition.tasks.length, count);
  const over = loadPlanUpload(yaml + '      - { id: OVER, title: Extra node, requires: none }\n', null, { now });
  assert.equal(over.ok, false);
  assert.ok(over.issues.some((issue) => issue.code === 'limit-exceeded' && issue.params?.count === count + 1));
}

function repeatedParts(total) {
  const repetitions = 1000;
  const full = Math.floor(total / (repetitions + 1));
  const remainder = total % (repetitions + 1);
  const rows = Array.from({ length: full + Number(remainder !== 0) }, (_, i) => {
    const repeat = i < full ? repetitions : remainder - 1;
    return `      - { uid: ${uid(`scaleSeries${i}x`)}, id: R${i}, title: Series ${i}, requires: none${repeat > 0 ? `, repeat: ${repeat}` : ''} }\n`;
  });
  const half = Math.floor(rows.length / 2);
  return [rows.slice(0, half), rows.slice(half)].map((entries, i) => {
    const index = i + 1;
    const envelope = JSON.stringify({ format: 8, plan_uid: uid('scalePlan'), delivery: 'scale-test-delivery', base: 'scale', index, total: 2, declarations: entries.length });
    return { name: `scale.part${index}.yaml`, text: `${format}part: ${envelope}\n${plan}${line}${entries.join('')}end_part: ${envelope}\n` };
  });
}

function checkExpandedLimit() {
  assert.equal(PLAN_LIMITS.steps, 1_048_576);
  const count = PLAN_LIMITS.steps + 1;
  const over = loadPlanParts(repeatedParts(count), null, { now });
  assert.equal(over.ok, false);
  assert.ok(over.issues.some((issue) => issue.code === 'limit-exceeded' && issue.params?.what === 'steps' && issue.params.count === count));
  const smallerLimit = 1100;
  const atLimit = loadPlanParts(repeatedParts(smallerLimit), null, { now, maxSteps: smallerLimit });
  assert.equal(atLimit.ok, true, JSON.stringify(atLimit.issues.slice(0, 4)));
  assert.equal(atLimit.definition.tasks.length, smallerLimit);
  if (process.env.QA_EXHAUSTIVE_SCALE === '1') {
    const full = loadPlanParts(repeatedParts(PLAN_LIMITS.steps), null, { now });
    assert.equal(full.ok, true, JSON.stringify(full.issues.slice(0, 4)));
    assert.equal(full.definition.tasks.length, PLAN_LIMITS.steps);
  }
}

sample(1000);
sample(5001);
sample(5001, `, description: ${JSON.stringify('A moderately detailed description of the activity. '.repeat(10))}`);
checkFileLimit();
checkExpandedLimit();
await mkdir(results, { recursive: true });
const report = { node: process.version, platform: process.platform, arch: process.arch, cases: measure, exhaustiveExpandedLimit: process.env.QA_EXHAUSTIVE_SCALE === '1' };
await writeFile(join(results, 'scale.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(report);
