// @vitest-environment jsdom
import type { ChangeItem, Issue } from '@plan/core';
import { createElement } from 'react';
import { act } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { buttonByText, click, dialogs, flush, installMatchMedia, key, loadLanguage, mount, type, type Mounted } from './dom.ts';
import { FORMAT_VERSION } from '@plan/config';

/**
 * Component tests (jsdom) of the import dialogs: REQ_UPLOAD_LEAVE (every way of closing asks, even
 * an empty dialog; one question per attempt; staying keeps the focus; a completed import closes by
 * itself), REQ_YAML_ERROR_MODAL («View» / «View more» stay inside with the files), REQ_YAML_TXT in
 * the list of files, REQ_CHANGES_EXTEND (the whole list reaches its last change) and
 * REQ_DOC_SUGGESTIONS (the suggestion is only a placeholder: never in the draft nor in the Word).
 */

const api = vi.hoisted(() => ({
  previewUpload: vi.fn(),
  applyUpload: vi.fn(),
  draft: vi.fn(),
  saveDraft: vi.fn(),
  assistantDocument: vi.fn(),
  uploadChanges: vi.fn(),
}));

vi.mock('../../src/app/flowsApi.ts', async (orig) => {
  const real = await orig<typeof import('../../src/app/flowsApi.ts')>();
  return { ...real, flowsApi: { ...real.flowsApi, ...api } };
});
vi.mock('../../src/app/sync.ts', async (orig) => ({ ...(await orig<typeof import('../../src/app/sync.ts')>()), reloadSnapshot: vi.fn(async () => undefined) }));

let store: typeof import('../../src/app/store.ts');
let ui: typeof import('../../src/app/ui.ts');
let i18n: Awaited<ReturnType<typeof loadLanguage>>;
let DialogHost: typeof import('../../src/views/dialogs/Dialogs.tsx').DialogHost;
let view: Mounted | null = null;

beforeAll(async () => {
  installMatchMedia();
  i18n = await loadLanguage('en_US');
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined }));
  store = await import('../../src/app/store.ts');
  ui = await import('../../src/app/ui.ts');
  (await import('../../src/app/leave.ts')).installLeaveGuard();
  DialogHost = (await import('../../src/views/dialogs/Dialogs.tsx')).DialogHost;
});

afterEach(async () => {
  await act(async () => ui.closeDialog());
  await view?.unmount();
  view = null;
  vi.clearAllMocks();
});

const m = () => i18n.t();
const open = async (dialog: Parameters<typeof ui.openDialog>[0]) => {
  view = await mount(createElement(DialogHost));
  await act(async () => ui.openDialog(dialog));
  await flush();
};
const question = () => dialogs().find((d) => d.textContent?.includes(m().areas.flows.leave.title)) ?? null;
const importDialog = () => dialogs().find((d) => d.textContent?.includes(m().areas.flows.options.importTitle)) ?? null;

function drop(files: File[]) {
  const zone = document.querySelector('.drop-zone');
  if (!zone) throw new Error('No drop zone');
  const ev = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'dataTransfer', { value: { files } });
  return act(async () => {
    zone.dispatchEvent(ev);
  });
}

const P1 = `format: ${FORMAT_VERSION}\nplan:\n  title: Moving\n`;
const P2 = `format: ${FORMAT_VERSION}\npart:\n  index: 2\nlines:\n  - id: HOUSE\n    steps:\n      - id: X\n        requires: NOTHING\n`;

const preview = (patch: Record<string, unknown> = {}) => ({
  token: 't1',
  mode: 'full',
  intent: 'modify',
  files: ['tasks.yaml'],
  bytes: 10,
  issues: [],
  summary: { items: [], counts: { create: 0, delete: 0, change: 0, connect: 0, disconnect: 0, state: 0, info: 0 }, samePlan: true, lostProgress: 0 },
  stats: { lines: 1, steps: 2, tabs: 0 },
  filesLost: 0,
  replace: null,
  ...patch,
});

describe('REQ_UPLOAD_LEAVE · closing the YAML upload before sending', () => {
  const triggers: Array<[string, () => Promise<void>]> = [
    ['the close button', () => click(importDialog()?.querySelector('.modal-close'))],
    ['Cancel', () => click(buttonByText(m().common.cancel, importDialog() ?? document))],
    ['Escape', () => key(document.activeElement ?? importDialog(), 'Escape')],
    ['a tap outside', () => click(document.querySelector('.modal-backdrop'))],
    [
      'back navigation',
      async () => {
        // jsdom may drop the popstate of the quiet «back» earlier dialogs made when they closed (a
        // traversal it does not implement): leave.ts still waits for it, so a stale one is consumed first
        for (let i = 0; i < 12 && !question(); i++)
          await act(async () => {
            window.dispatchEvent(new PopStateEvent('popstate'));
          });
      },
    ],
  ];

  it.each(triggers)('asks with %s even when the dialog is empty, and staying keeps it open', async (_name, trigger) => {
    await open({ kind: 'yamlImport' });
    expect(importDialog()).not.toBeNull();
    await trigger();
    expect(question()).not.toBeNull();
    expect(store.getState().dialog?.kind).toBe('yamlImport');
    await click(buttonByText(m().areas.flows.leave.stay, question() ?? document));
    await flush();
    expect(question()).toBeNull();
    expect(importDialog()).not.toBeNull();
  });

  it('asks once per attempt, keeps the files when staying and gives the focus back; leaving closes it', async () => {
    await open({ kind: 'yamlImport' });
    await drop([new File([P1], 'tasks.yaml.txt')]);
    const choose = buttonByText(m().areas.flows.importer.chooseMore);
    choose?.focus();
    await key(choose, 'Escape');
    // Another way of closing while the question is open does not open a second one
    await click(document.querySelector('.modal-backdrop'));
    expect(dialogs().filter((d) => d.textContent?.includes(m().areas.flows.leave.title))).toHaveLength(1);
    await click(buttonByText(m().areas.flows.leave.stay, question() ?? document));
    await flush();
    expect(document.activeElement).toBe(choose);
    expect(importDialog()?.textContent).toContain('tasks.yaml');
    await click(importDialog()?.querySelector('.modal-close'));
    await click(buttonByText(m().areas.flows.leave.leave, question() ?? document));
    expect(store.getState().dialog).toBeNull();
    expect(dialogs()).toHaveLength(0);
  });

  it('a completed import closes its own flow without asking', async () => {
    api.previewUpload.mockResolvedValue(preview());
    api.applyUpload.mockResolvedValue({ seq: 1, hash: 'h', rev: 2 });
    await open({ kind: 'yamlImport', route: 'replace' });
    await drop([new File([P1], 'tasks.yaml')]);
    await click(buttonByText(m().areas.flows.importer.check));
    await flush();
    expect(importDialog()?.textContent).toContain(m().upload.preview);
    await click(buttonByText(m().upload.apply));
    await flush();
    expect(api.applyUpload).toHaveBeenCalledWith(expect.objectContaining({ token: 't1', confirmations: [] }));
    expect(question()).toBeNull();
    expect(store.getState().dialog).toBeNull();
  });
});

describe('REQ_YAML_TXT and REQ_YAML_ERROR_MODAL in the dialog', () => {
  it('shows the normalised name of tasks.yaml.txt and refuses a file that is not text with a reason', async () => {
    await open({ kind: 'yamlImport' });
    await drop([new File([P1], 'tasks.yaml.txt'), new File(['x'], 'notes.docx')]);
    const list = document.querySelector('.import-files');
    expect(list?.querySelector('.file-name')?.firstChild?.textContent).toBe('tasks.yaml');
    expect(list?.textContent).toContain(m().areas.flows.importer.renamed({ from: 'tasks.yaml.txt' }));
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('notes.docx');
  });

  it('«View» shows the place of a problem of the second part inside the dialog, with the files and the list kept; «View more» shows more', async () => {
    const { ApiError } = await import('../../src/app/http.ts');
    const issues: Issue[] = [
      ...Array.from({ length: 9 }, (_, i): Issue => ({ severity: 'error', code: 'yaml-syntax', params: {}, file: 'trip.part1.yaml', line: i + 1, col: 1 })),
      { severity: 'error', code: 'yaml-syntax', params: {}, file: 'trip.part2.yaml', line: 8, col: 19 },
    ];
    api.previewUpload.mockRejectedValue(new ApiError(422, 'plan-invalid', 'The plan has problems', { issues }));
    await open({ kind: 'yamlImport', route: 'modify' });
    await drop([new File([P1], 'trip.part1.yaml'), new File([P2], 'trip.part2.yaml')]);
    await click(buttonByText(m().areas.flows.importer.check));
    await flush();
    const panel = document.querySelector('.import-issues');
    expect(panel).not.toBeNull();
    expect(panel?.querySelectorAll('.import-issue-list > li:not(.issue-more)')).toHaveLength(8);
    // «View more»: a button of the dialog (it never sends nor closes)
    const more = buttonByText(m().areas.flows.importer.viewMore({ n: 2, more: 2 }));
    expect(more?.type).toBe('button');
    await click(more);
    expect(document.querySelectorAll('.import-issue-list > li:not(.issue-more)')).toHaveLength(10);
    const views = [...document.querySelectorAll('.import-issue-list button.link-btn')] as HTMLButtonElement[];
    expect(views.every((b) => b.type === 'button')).toBe(true);
    await click(views.at(-1));
    await flush();
    const detail = document.querySelector('.issue-detail');
    expect(detail?.textContent).toContain('trip.part2.yaml');
    expect(detail?.querySelector('.excerpt-here')?.textContent).toContain('requires: NOTHING');
    expect(store.getState().dialog?.kind).toBe('yamlImport');
    expect(dialogs()).toHaveLength(1);
    expect(document.querySelector('.import-files')?.textContent).toContain('trip.part2.yaml');
    // Correct and check again with the same set of files
    api.previewUpload.mockResolvedValue(preview({ files: ['trip.part1.yaml', 'trip.part2.yaml'] }));
    await click(buttonByText(m().areas.flows.importer.check));
    await flush();
    const sent = api.previewUpload.mock.calls.at(-1)?.[0] as { files: File[] };
    expect(sent.files.map((f) => f.name)).toEqual(['trip.part1.yaml', 'trip.part2.yaml']);
  });

  it('an update that deletes needs its explicit confirmation before Apply works', async () => {
    api.previewUpload.mockResolvedValue(preview({ mode: 'update', deletions: [{ uid: 'u1', kind: 'line', id: 'TRAMITES', name: 'Paperwork', steps: ['a', 'b', 'c'], moved: [], detached: [] }] }));
    api.applyUpload.mockResolvedValue({ seq: 1, hash: 'h', rev: 2 });
    await open({ kind: 'yamlImport', route: 'modify' });
    await drop([new File([P1], 'cambios.yaml')]);
    await click(buttonByText(m().areas.flows.importer.check));
    await flush();
    const apply = buttonByText(m().upload.apply);
    expect(apply?.disabled).toBe(true);
    expect(document.querySelector('.import-deletions')?.textContent).toContain('Paperwork');
    expect(document.querySelector('.import-deletions')?.textContent).toContain(m().areas.flows.importer.deletions.steps({ n: 3 }));
    const box = document.querySelector('.import-deletions input[type="checkbox"]') as HTMLInputElement;
    await click(box);
    expect(buttonByText(m().upload.apply)?.disabled).toBe(false);
    await click(buttonByText(m().upload.apply));
    await flush();
    expect(api.applyUpload).toHaveBeenCalledWith(expect.objectContaining({ confirmations: [], deletions: ['u1'] }));
  });
});

describe('errors the server may add later', () => {
  it('a code without a sentence in this build shows the generic sentence and keeps the dialog and the preview', async () => {
    const { ApiError } = await import('../../src/app/http.ts');
    const { errorSentence } = await import('../../src/views/dialogs/errorSentence.ts');
    api.previewUpload.mockResolvedValue(preview({ mode: 'update', deletions: [{ uid: 'u1', kind: 'step', id: 'X', name: 'Step', steps: [], moved: [], detached: [] }] }));
    api.applyUpload.mockRejectedValue(new ApiError(400, 'delete-unconfirmed' as never, 'The deletions were not confirmed', { params: { count: 1, missing: 1 } }));
    await open({ kind: 'yamlImport', route: 'modify' });
    await drop([new File([P1], 'cambios.yaml')]);
    await click(buttonByText(m().areas.flows.importer.check));
    await flush();
    await click(document.querySelector('.import-deletions input[type="checkbox"]'));
    await click(buttonByText(m().upload.apply));
    await flush();
    const expected = errorSentence(m(), { code: 'delete-unconfirmed' as never, params: { count: 1, missing: 1 } });
    expect(expected.length).toBeGreaterThan(5);
    expect(document.querySelector('.import-preview [role="alert"]')?.textContent).toBe(expected);
    expect(store.getState().dialog?.kind).toBe('yamlImport');
    expect(errorSentence(m(), { code: 'not-a-code' as never, params: {} })).toBe(m().common.unknownError);
  });
});

describe('REQ_CHANGES_EXTEND · «View all»', () => {
  it('opens the whole list with its total and reaches the last change with the keyboard', async () => {
    const changes: ChangeItem[] = Array.from({ length: 3000 }, (_, i) => ({ kind: i % 3 ? 'change' : 'create', target: 'step', code: 'step-new', params: { title: `Step ${i + 1}`, line: 'House', uid: `u${i}` } }));
    api.previewUpload.mockResolvedValue(preview({ changes }));
    await open({ kind: 'yamlImport', route: 'modify' });
    await drop([new File([P1], 'grande.yaml')]);
    await click(buttonByText(m().areas.flows.importer.check));
    await flush();
    expect(document.querySelectorAll('.change-list li')).toHaveLength(8);
    await click(buttonByText(m().areas.flows.importer.viewAll({ n: 3000 })));
    const list = document.querySelector('.change-virtual') as HTMLElement;
    expect(list.getAttribute('role')).toBe('listbox');
    expect(document.querySelector('.change-all-head')?.textContent).toContain(m().areas.flows.importer.total({ n: 3000 }));
    // Only a window of rows is drawn
    expect(list.querySelectorAll('[role="option"]').length).toBeLessThan(60);
    list.focus();
    await key(list, 'End');
    const active = list.getAttribute('aria-activedescendant');
    const last = active ? document.getElementById(active) : null;
    expect(last?.getAttribute('aria-posinset')).toBe('3000');
    expect(last?.getAttribute('aria-setsize')).toBe('3000');
    expect(last?.textContent).toContain('Step 3000');
    await key(list, 'Home');
    expect(document.getElementById(list.getAttribute('aria-activedescendant') ?? '')?.getAttribute('aria-posinset')).toBe('1');
    // A counter filters the list (the total stays told)
    await click(document.querySelector('.change-counters .tag-toggle'));
    expect(document.querySelector('.change-all-head')?.textContent).toContain(m().areas.flows.importer.shownOf({ n: 1000, total: 3000 }));
    // Contracting keeps the total and the way back
    await click(buttonByText(m().areas.flows.importer.viewLess({ n: 3000 })));
    expect(buttonByText(m().areas.flows.importer.viewAll({ n: 3000 }))).not.toBeNull();
  });
});

describe('REQ_CHANGES_EXTEND · the whole manifest of the server, read by pages', () => {
  it('shows the total at once and reaches the last of 12,000 changes (its page is asked for)', async () => {
    const item = (i: number) => ({ uid: `u${i}`, kind: 'step' as const, id: `S${i}`, title: `Step ${i + 1}`, op: (i % 2 ? 'update' : 'create') as 'update' | 'create', fields: i % 2 ? ['due', 'title'] : [] });
    api.previewUpload.mockResolvedValue(
      preview({
        manifest: { digest: 'd'.repeat(64), total: 12_000, items: Array.from({ length: 20 }, (_, i) => item(i)), source: 'upload' },
        summary: { items: [], counts: { create: 6000, delete: 0, change: 6000, connect: 0, disconnect: 0, state: 0, info: 0 }, samePlan: true, lostProgress: 0 },
      }),
    );
    api.uploadChanges.mockImplementation(async (_token: string, offset: number, limit: number) => ({ total: 12_000, offset, items: Array.from({ length: limit }, (_, i) => item(offset + i)) }));
    await open({ kind: 'yamlImport', route: 'modify' });
    await drop([new File([P1], 'grande.yaml')]);
    await click(buttonByText(m().areas.flows.importer.check));
    await flush();
    await click(buttonByText(m().areas.flows.importer.viewAll({ n: 12_000 })));
    const list = document.querySelector('.change-virtual') as HTMLElement;
    expect(document.querySelector('.change-all-head')?.textContent).toContain(m().areas.flows.importer.total({ n: 12_000 }));
    expect(list.querySelector('[aria-posinset="1"]')?.textContent).toContain('Step 1');
    expect(list.querySelector('[aria-posinset="2"]')?.textContent).toContain('due, title');
    await key(list, 'End');
    await flush();
    const last = document.getElementById(list.getAttribute('aria-activedescendant') ?? '');
    expect(last?.getAttribute('aria-posinset')).toBe('12000');
    expect(last?.textContent).toContain('Step 12000');
    expect(api.uploadChanges).toHaveBeenCalledWith('t1', 11_000, 1000);
    // The approval of what was shown goes with the apply
    api.applyUpload.mockResolvedValue({ seq: 1, hash: 'h', rev: 2 });
    await click(buttonByText(m().upload.apply));
    await flush();
    expect(api.applyUpload).toHaveBeenCalledWith(expect.objectContaining({ token: 't1', approve: 'd'.repeat(64) }));
  });
});

describe('REQ_DOC_SUGGESTIONS · the suggestion is only a placeholder', () => {
  it('shows a suggestion in the empty box and never sends it as the draft nor the request', async () => {
    // A draft belongs to the account signed in: it is sent only for it
    await act(async () => store.update({ session: { uid: 'A'.repeat(64), role: 'user', username: 'ana' } as never }));
    api.draft.mockResolvedValue({ draft: null });
    api.saveDraft.mockImplementation(async (_flow: string, body: { text: string }) => ({ draft: { flow: 'create', planUid: null, text: body.text, revision: 1, updatedAt: '2026-11-10T10:00:00Z' } }));
    api.assistantDocument.mockResolvedValue({ blob: new Blob(['x']), fileName: 'assistant-create.docx' });
    await open({ kind: 'ai', start: 'replace' });
    const box = document.querySelector('textarea.field-suggestion') as HTMLTextAreaElement;
    const suggestion = box.placeholder;
    expect(suggestion.length).toBeGreaterThan(10);
    expect(box.value).toBe('');
    const download = buttonByText(m().areas.flows.ai.download);
    expect(download?.disabled).toBe(true);
    await type(box, 'Organise the move in March');
    await click(buttonByText(m().areas.flows.ai.download));
    await flush();
    expect(api.assistantDocument).toHaveBeenCalledWith(expect.objectContaining({ mode: 'create', request: 'Organise the move in March' }));
    const sent = [...api.saveDraft.mock.calls.map((c) => JSON.stringify(c[1])), ...api.assistantDocument.mock.calls.map((c) => JSON.stringify(c[0]))];
    expect(sent.length).toBeGreaterThan(1);
    for (const body of sent) expect(body).not.toContain(suggestion.slice(0, 20));
    expect(document.querySelector('.callout-ok')?.textContent).toContain(m().areas.flows.ai.downloaded);
    // Leaving the flow asks first too
    await click(dialogs()[0]?.querySelector('.modal-close'));
    expect(question()?.textContent).toContain(m().areas.flows.leave.bodyDraft);
    expect(api.saveDraft.mock.calls.every((c) => (c[1] as { accountUid?: string }).accountUid === 'A'.repeat(64))).toBe(true);
    await act(async () => store.update({ session: null }));
  });
});
