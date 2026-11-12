import type { PlanResponse, UploadPreviewResponse } from '@plan/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ANA, codeOf, startApp, uid, type Client, type TestApp } from './helpers.ts';

/** Removing an existing line in a partial upload must work with one file and with split YAML. */
const PLAN_UID = uid('remove-lines-regression-plan');
const initial = `format: 8
plan:
  uid: ${PLAN_UID}
  title: Regression test
  start: 2026-11-01
lines:
  - id: KEEP
    name: Keep this line
    steps:
      - { id: KEEP1, title: Keep the task }
  - id: DROP
    name: Delete this line
    steps:
      - { id: DROP1, title: Remove the task }
`;
const added = `lines:
  - id: NEW
    name: New line
    steps:
      - { id: NEW1, title: Create this task }
`;
const removal = 'format: 8\nmode: lines\nremove_lines: [DROP]\n';
const changeFiles = {
  single: [{ name: 'changes.yaml', text: removal + added }],
  split: [
    { name: 'changes.part1.yaml', text: removal },
    { name: 'changes.part2.yaml', text: `format: 8\nmode: lines\n${added}` },
  ],
  splitSecond: [
    { name: 'changes.part1.yaml', text: `format: 8\nmode: lines\n${added}` },
    { name: 'changes.part2.yaml', text: removal },
  ],
};

let t: TestApp;
let ana: Client;
beforeEach(async () => {
  t = await startApp();
  ana = await t.login(ANA);
});
afterEach(async () => t.close());

async function preview(files: Array<{ name: string; text: string }>, intent: 'replace' | 'modify') {
  return ana.post('/api/plan/upload/preview', { files, intent });
}

async function apply(files: Array<{ name: string; text: string }>, intent: 'replace' | 'modify') {
  const p = await ana.ok<UploadPreviewResponse>(preview(files, intent));
  const r = await ana.post('/api/plan/upload/apply', { files, intent, token: p.token });
  expect(r.statusCode).toBe(200);
  return p;
}

describe('explicit line deletion during YAML modification', () => {
  it.each([
    ['single', changeFiles.single],
    ['split (remove_lines in part 1)', changeFiles.split],
    ['split (remove_lines in part 2)', changeFiles.splitSecond],
  ] as const)('accepts remove_lines in a %s upload and preserves the retained line', async (_kind, files) => {
    await apply([{ name: 'initial.yaml', text: initial }], 'replace');
    const before = await ana.ok<PlanResponse>(ana.get('/api/plan'));
    const keepUid = before.document?.lines.find((line) => line.id === 'KEEP')?.uid;
    const keepStepUid = before.document?.lines.find((line) => line.id === 'KEEP')?.steps[0]?.uid;
    expect(keepUid).toBeTruthy();
    expect(keepStepUid).toBeTruthy();

    const p = await apply([...files], 'modify');
    expect(p.mode).toBe('lines');
    expect(p.intent).toBe('modify');
    const updated = await ana.ok<PlanResponse>(ana.get('/api/plan'));
    expect(updated.document?.lines.map((line) => line.id)).toEqual(['KEEP', 'NEW']);
    expect(updated.document?.lines[0]?.uid).toBe(keepUid);
    expect(updated.document?.lines[0]?.steps[0]?.uid).toBe(keepStepUid);
  });

  it('still rejects a full modify upload that silently drops an existing line', async () => {
    await apply([{ name: 'initial.yaml', text: initial }], 'replace');
    const omitted = initial.replace(/  - id: DROP\n[\s\S]*$/, '');
    const r = await preview([{ name: 'omitted.yaml', text: omitted }], 'modify');
    expect(r.statusCode).toBe(422);
    expect(codeOf(r)).toBe('upload-intent');
  });
});
