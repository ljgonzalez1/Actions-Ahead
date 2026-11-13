import { FORMAT_VERSION, REPLACE_CONFIRMATIONS } from '@plan/config';
import type { Issue, PlanChangeResponse } from '@plan/core';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../src/app/http.ts';
import type { UploadApplyBody, UploadPreview, UploadPreviewInput } from '../../src/app/flowsApi.ts';
import { applyBodyFor, createImportSession, sourceExcerpt, type ImportApi } from '../../src/app/importSession.ts';

/**
 * REQ_YAML_ERROR_MODAL, REQ_IMPORT_QA, REQ_UPDATE_NO_DELETE (UI): one import keeps its files,
 * its text and its problems through a refused preview; «View» navigates inside; checking again uses
 * the same files; the confirmations of a replacement and of explicit deletions are required.
 */

const part = (name: string, text: string) => new File([text], name);
const P1 = `format: ${FORMAT_VERSION}\npart:\n  index: 1\nplan:\n  title: Moving\n`;
const P2 = `format: ${FORMAT_VERSION}\npart:\n  index: 2\nlines:\n  - id: HOUSE\n    steps:\n      - id: X\n        requires: NOTHING\nend: {}\n`;

const preview = (patch: Partial<UploadPreview> = {}): UploadPreview => ({
  token: 'tok-1',
  mode: 'full',
  intent: 'modify',
  files: ['trip.part1.yaml', 'trip.part2.yaml'],
  bytes: 120,
  issues: [],
  summary: { items: [], counts: { create: 0, delete: 0, change: 0, connect: 0, disconnect: 0, state: 0, info: 0 }, samePlan: true, lostProgress: 0 },
  stats: { lines: 1, steps: 1, tabs: 0 },
  filesLost: 0,
  replace: null,
  ...patch,
});

const deletion = (uid: string, kind: 'step' | 'line', name: string, steps = 0) => ({ uid, kind, id: uid.toUpperCase(), name, steps: Array.from({ length: steps }, (_, i) => `s${i}`), moved: [], detached: [] });

const issueIn2: Issue = { severity: 'error', code: 'ref-unknown' as Issue['code'], params: { ref: 'NOTHING' }, file: 'trip.part2.yaml', line: 8, col: 19 };
const rejected = () => new ApiError(422, 'plan-invalid', 'The plan has problems', { issues: [{ severity: 'error', code: 'yaml-syntax', params: {}, file: 'trip.part1.yaml', line: 2, col: 1 }, issueIn2] });

function fakeApi(over: Partial<ImportApi> = {}) {
  const calls: { preview: UploadPreviewInput[]; apply: UploadApplyBody[] } = { preview: [], apply: [] };
  const api: ImportApi = {
    preview: vi.fn(async (input: UploadPreviewInput) => {
      calls.preview.push(input);
      return preview();
    }),
    apply: vi.fn(async (body) => {
      calls.apply.push(body);
      return { seq: 2, hash: 'h', rev: 3 } satisfies PlanChangeResponse;
    }),
    ...over,
  };
  return { api, calls };
}

describe('one import, from the files to the applied plan', () => {
  it('sends the parts in the order of their numbers with their exact bytes', async () => {
    const { api, calls } = fakeApi();
    const s = createImportSession({ route: 'modify', api, onApplied: vi.fn() });
    const second = part('trip.part2.yaml.txt', P2);
    const first = part('trip.part1.yaml', P1);
    s.addFiles([second, first]);
    expect(s.getState().files.map((f) => f.name)).toEqual(['trip.part2.yaml', 'trip.part1.yaml']);
    await s.check();
    expect(calls.preview[0]?.files).toEqual([first, second]);
    expect(s.getState().stage).toBe('preview');
  });

  it('a refused preview keeps the files, the text and every problem, and «View» stays inside with file, line and column — also of the second part', async () => {
    const { api } = fakeApi({ preview: vi.fn(async () => Promise.reject(rejected())) });
    const s = createImportSession({ route: 'modify', api, onApplied: vi.fn() });
    s.addFiles([part('trip.part1.yaml', P1), part('trip.part2.yaml', P2)]);
    await s.check();
    const st = s.getState();
    expect(st.stage).toBe('input');
    expect(st.files).toHaveLength(2);
    expect(st.error?.issues).toHaveLength(2);
    await s.focusIssue(1);
    const ex = s.getState().excerpt;
    expect(ex).toMatchObject({ file: 'trip.part2.yaml', line: 8, col: 19 });
    expect(ex?.lines.find((l) => l.here)?.text).toContain('requires: NOTHING');
    // Closing the detail keeps the list and the files
    s.closeIssue();
    expect(s.getState()).toMatchObject({ focused: null, excerpt: null, stage: 'input' });
    expect(s.getState().error?.issues).toHaveLength(2);
    expect(s.getState().files).toHaveLength(2);
  });

  it('«View» on a problem hidden behind «View more» shows it first', async () => {
    const many: Issue[] = Array.from({ length: 30 }, (_, i) => ({ severity: 'error', code: 'yaml-syntax', params: {}, line: i + 1, col: 1 }));
    const { api } = fakeApi({ preview: vi.fn(async () => Promise.reject(new ApiError(422, 'plan-invalid', 'x', { issues: many }))) });
    const s = createImportSession({ route: 'replace', api, onApplied: vi.fn() });
    s.setMode('text');
    s.setText(Array.from({ length: 30 }, (_, i) => `k${i}: v`).join('\n'));
    await s.check();
    expect(s.getState().issuesShown).toBe(8);
    s.showMoreIssues();
    expect(s.getState().issuesShown).toBe(48);
    await s.focusIssue(29);
    expect(s.getState().excerpt?.lines.find((l) => l.here)).toEqual({ n: 30, text: 'k29: v', here: true });
  });

  it('pasted text is cleaned and sent as tasks.yaml; blank text is not sent', async () => {
    const { api, calls } = fakeApi();
    const s = createImportSession({ route: 'replace', api, onApplied: vi.fn() });
    s.setMode('text');
    s.setText('  \n');
    await s.check();
    expect(calls.preview).toHaveLength(0);
    s.setText(`\`\`\`yaml\nformat: ${FORMAT_VERSION}\n\`\`\``);
    await s.check();
    expect(calls.preview[0]).toMatchObject({ route: 'replace', textName: 'tasks.yaml' });
    expect(calls.preview[0]?.text).not.toContain('```');
  });

  it('changing the input voids the preview and its confirmations', async () => {
    const { api } = fakeApi({ preview: vi.fn(async () => preview({ replace: { confirm: true, lines: 2, steps: 9, files: 1 } })) });
    const s = createImportSession({ route: 'replace', api, onApplied: vi.fn() });
    s.addFiles([part('a.yaml', P1)]);
    await s.check();
    s.setUnderstood(true);
    s.addFiles([part('b.yaml', P1)]);
    expect(s.getState()).toMatchObject({ stage: 'input', preview: null, understood: false });
  });
});

describe('confirmations (REQ_REPLACE_DOUBLE_CONFIRMATION, REQ_UPDATE_NO_DELETE)', () => {
  it('replacing a plan with content needs the box and the second screen; an empty plan needs neither', () => {
    const p = preview({ replace: { confirm: true, lines: 1, steps: 2, files: 0 } });
    expect(applyBodyFor({ route: 'replace', preview: p, understood: false, second: false, deletesConfirmed: false })).toBeNull();
    expect(applyBodyFor({ route: 'replace', preview: p, understood: true, second: false, deletesConfirmed: false })).toBeNull();
    expect(applyBodyFor({ route: 'replace', preview: p, understood: true, second: true, deletesConfirmed: false })).toEqual({ confirmations: [...REPLACE_CONFIRMATIONS] });
    expect(applyBodyFor({ route: 'replace', preview: preview({ replace: { confirm: false, lines: 0, steps: 0, files: 0 } }), understood: false, second: false, deletesConfirmed: false })).toEqual({ confirmations: [] });
  });

  it('an update that deletes needs its explicit confirmation, and then carries every deleted uid; the manifest shown is approved', () => {
    const p = preview({ deletions: [deletion('u9', 'line', 'Paperwork', 4), deletion('u7', 'step', 'Sell the armchair')], manifest: { digest: 'a'.repeat(64), total: 3, items: [], source: 'assistant' } });
    expect(applyBodyFor({ route: 'modify', preview: p, understood: false, second: false, deletesConfirmed: false })).toBeNull();
    expect(applyBodyFor({ route: 'modify', preview: p, understood: false, second: false, deletesConfirmed: true })).toEqual({ confirmations: [], deletions: ['u9', 'u7'], approve: 'a'.repeat(64) });
  });

  it('apply sends the token and the confirmations, then the flow is done (it closes by itself)', async () => {
    const onApplied = vi.fn();
    const { api, calls } = fakeApi({ preview: vi.fn(async () => preview({ replace: { confirm: true, lines: 1, steps: 1, files: 0 }, deletions: [deletion('u', 'step', 'Step')] })) });
    const s = createImportSession({ route: 'replace', api, onApplied });
    s.addFiles([part('a.yaml', P1)]);
    await s.check();
    expect(await s.apply()).toBe(false);
    s.setUnderstood(true);
    s.askSecond();
    s.setDeletesConfirmed(true);
    expect(await s.apply()).toBe(true);
    expect(calls.apply[0]).toMatchObject({ token: 'tok-1', confirmations: [...REPLACE_CONFIRMATIONS], deletions: ['u'] });
    expect(onApplied).toHaveBeenCalledOnce();
    expect(s.getState().stage).toBe('done');
  });

  it('a preview that went stale (the plan changed) goes back with the same files, and checking again re-sends them', async () => {
    let n = 0;
    const { api, calls } = fakeApi({
      apply: vi.fn(async () => {
        n++;
        if (n === 1) throw new ApiError(409, 'upload-token', 'The preview is no longer valid');
        return { seq: 1, hash: 'h', rev: 2 };
      }),
    });
    const s = createImportSession({ route: 'modify', api, onApplied: vi.fn() });
    const f = part('a.yaml', P1);
    s.addFiles([f]);
    await s.check();
    expect(await s.apply()).toBe(false);
    expect(s.getState()).toMatchObject({ stage: 'input', stale: true, preview: null });
    expect(s.getState().files[0]?.file).toBe(f);
    await s.check();
    expect(calls.preview[1]?.files?.[0]).toBe(f);
    expect(await s.apply()).toBe(true);
  });

  it('an assistant proposal that changed after it was approved goes back to check again (nothing applied)', async () => {
    const { api } = fakeApi({ apply: vi.fn(async () => Promise.reject(new ApiError(409, 'proposal-changed' as never, 'changed'))) });
    const s = createImportSession({ route: 'modify', api, onApplied: vi.fn(), source: 'assistant' });
    s.addFiles([part('a.yaml', P1)]);
    expect(s.readyInput()).toMatchObject({ ok: true, input: { source: 'assistant' } });
    await s.check();
    await s.apply();
    expect(s.getState()).toMatchObject({ stage: 'input', stale: true });
  });

  it('another failure while applying keeps the preview and says why', async () => {
    const { api } = fakeApi({ apply: vi.fn(async () => Promise.reject(new ApiError(503, 'unavailable', 'down', {}, true))) });
    const s = createImportSession({ route: 'modify', api, onApplied: vi.fn() });
    s.addFiles([part('a.yaml', P1)]);
    await s.check();
    await s.apply();
    expect(s.getState()).toMatchObject({ stage: 'preview', applyError: { code: 'unavailable' } });
  });
});

describe('sourceExcerpt', () => {
  it('numbers the lines around the problem and marks its line; out of range gives nothing', () => {
    const ex = sourceExcerpt('a\nb\nc\nd\ne', 3, 2, 'x.yaml');
    expect(ex?.lines.map((l) => `${l.n}${l.here ? '*' : ''}`)).toEqual(['1', '2', '3*', '4', '5']);
    expect(sourceExcerpt('a', 0, 1)).toBeNull();
    expect(sourceExcerpt('a', 2, 1)).toBeNull();
    expect(sourceExcerpt('a\r\nb', 2, 0)?.col).toBe(1);
  });
});
