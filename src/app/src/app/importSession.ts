import { FILE_LIMITS, REPLACE_CONFIRMATIONS, YAML_IMPORT } from '@plan/config';
import type { Issue, PlanChangeResponse } from '@plan/core';
import type { UploadApplyBody, UploadPreview, UploadPreviewInput } from './flowsApi.ts';
import { addYamlFiles, checkPartNames, preparePastedYaml, removeYamlFile, type PickedYaml, type SelectionProblem } from './importer.ts';
import type { ErrorInfo, PlanRoute } from './types.ts';
import { errorInfo } from './ui.ts';

/**
 * One import of YAML (AP2_YAML_ERROR_MODAL, AP2_IMPORTACION_QA, AP2_ACTUALIZAR_SIN_BORRAR): the files
 * or the pasted text, what the server said about them and the confirmations, kept apart from the
 * dialog that draws them. A rejected preview keeps the text, the files and the list of problems;
 * «View» and «View more» only move inside the dialog; correcting a file and checking again uses the
 * same set of files. The dialog is closed only by its own close (asked first) or by a completed import.
 */

export type ImportStage = 'input' | 'checking' | 'preview' | 'applying' | 'done';
export type ImportMode = 'files' | 'text';

/** Where a problem is, read from the files on this device (a few lines around it) */
export interface SourceExcerpt {
  file: string | null;
  line: number;
  col: number;
  lines: Array<{ n: number; text: string; here: boolean }>;
}

export interface ImportState {
  route: PlanRoute;
  mode: ImportMode;
  files: PickedYaml[];
  text: string;
  /** Files that were not added (the others stay) */
  selection: SelectionProblem[];
  stage: ImportStage;
  /** Progress of sending the files (0…1) */
  progress: number | null;
  preview: UploadPreview | null;
  /** The server refused the preview (its problems stay listed in the dialog) */
  error: ErrorInfo | null;
  /** The preview is no longer valid (the plan changed meanwhile, or it expired): check again with the same files */
  stale: boolean;
  /** Applying failed for another reason (the preview stays on the screen) */
  applyError: ErrorInfo | null;
  issuesShown: number;
  /** The problem whose place is shown (index in the list of the error) */
  focused: number | null;
  excerpt: SourceExcerpt | null;
  /** Replacing a plan with content: the box ticked, then the second screen */
  understood: boolean;
  second: boolean;
  /** An update that deletes elements: their deletion was confirmed explicitly */
  deletesConfirmed: boolean;
}

export interface ImportApi {
  preview(input: UploadPreviewInput, onProgress?: (fraction: number) => void): Promise<UploadPreview>;
  apply(body: UploadApplyBody): Promise<PlanChangeResponse>;
}

/** Errors that mean «the preview is no longer the plan»: nothing was applied; the same files are checked again */
const STALE_CODES = new Set(['upload-token', 'plan-conflict', 'proposal-changed']);

const CONTEXT_LINES = 2;

/** The lines around a problem, numbered, with the line of the problem marked */
export function sourceExcerpt(text: string, line: number, col: number, file: string | null = null, context = CONTEXT_LINES): SourceExcerpt | null {
  if (!Number.isInteger(line) || line < 1) return null;
  const all = text.replace(/\r\n?/g, '\n').split('\n');
  if (line > all.length) return null;
  const from = Math.max(1, line - context);
  const to = Math.min(all.length, line + context);
  const lines: SourceExcerpt['lines'] = [];
  for (let n = from; n <= to; n++) lines.push({ n, text: all[n - 1] ?? '', here: n === line });
  return { file, line, col: Math.max(1, col || 1), lines };
}

/**
 * What an apply carries (null: a confirmation is still missing): both confirmations of a replacement
 * of a plan with content, every explicit deletion by uid once the person confirmed them, and the
 * digest of the manifest that was shown (an assistant's proposal is applied only as approved).
 */
export function applyBodyFor(s: Pick<ImportState, 'route' | 'preview' | 'understood' | 'second' | 'deletesConfirmed'>): Omit<UploadApplyBody, 'route' | 'token'> | null {
  const p = s.preview;
  if (!p) return null;
  const confirmations: string[] = [];
  if (s.route === 'replace' && p.replace?.confirm) {
    if (!s.understood || !s.second) return null;
    confirmations.push(...REPLACE_CONFIRMATIONS);
  }
  const deletions = (p.deletions ?? []).map((d) => d.uid);
  if (deletions.length && !s.deletesConfirmed) return null;
  return { confirmations, ...(deletions.length ? { deletions } : {}), ...(p.manifest?.digest ? { approve: p.manifest.digest } : {}) };
}

export function createImportSession(opts: { route: PlanRoute; api: ImportApi; onApplied: (route: PlanRoute, r: PlanChangeResponse) => void | Promise<void>; limitBytes?: number; source?: 'upload' | 'assistant' }) {
  const limit = opts.limitBytes ?? FILE_LIMITS.yamlBytes;
  let state: ImportState = {
    route: opts.route,
    mode: 'files',
    files: [],
    text: '',
    selection: [],
    stage: 'input',
    progress: null,
    preview: null,
    error: null,
    stale: false,
    applyError: null,
    issuesShown: YAML_IMPORT.issuesShown,
    focused: null,
    excerpt: null,
    understood: false,
    second: false,
    deletesConfirmed: false,
  };
  const listeners = new Set<() => void>();
  const set = (patch: Partial<ImportState>) => {
    state = { ...state, ...patch };
    for (const l of listeners) l();
  };
  /** Anything that changes the input voids the preview and its confirmations (they were about other bytes) */
  const inputChanged = (patch: Partial<ImportState>) =>
    set({ ...patch, stage: 'input', preview: null, error: null, stale: false, applyError: null, focused: null, excerpt: null, understood: false, second: false, deletesConfirmed: false, issuesShown: YAML_IMPORT.issuesShown });

  const busy = () => state.stage === 'checking' || state.stage === 'applying';

  /** What would be sent now, or why it cannot be sent */
  function readyInput(): { ok: true; input: UploadPreviewInput } | { ok: false; reason: 'empty' | 'names'; problem?: { code: string; params: Issue['params'] } } {
    if (state.mode === 'text') {
      const p = preparePastedYaml(state.text);
      if (p.blank) return { ok: false, reason: 'empty' };
      return { ok: true, input: { route: state.route, text: p.text, textName: YAML_IMPORT.pastedName, ...(opts.source ? { source: opts.source } : {}) } };
    }
    if (!state.files.length) return { ok: false, reason: 'empty' };
    const names = checkPartNames(state.files);
    if (!names.ok) return { ok: false, reason: 'names', problem: { code: names.code, params: names.params } };
    return { ok: true, input: { route: state.route, files: names.order.map((f) => f.file), ...(opts.source ? { source: opts.source } : {}) } };
  }

  async function sourceTextOf(file: string | null): Promise<string | null> {
    if (state.mode === 'text') return preparePastedYaml(state.text).text;
    const picked = file ? state.files.find((f) => f.name.toLowerCase() === file.toLowerCase() || f.originalName === file) : state.files.length === 1 ? state.files[0] : undefined;
    if (!picked) return null;
    try {
      return await picked.file.text();
    } catch {
      return null;
    }
  }

  return {
    getState: (): ImportState => state,
    subscribe(l: () => void): () => void {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    readyInput,
    /** Nothing typed and nothing attached (the close still asks: AP2_SUBIDA_SALIR) */
    isEmpty: () => !state.files.length && !state.text.trim(),
    setRoute(route: PlanRoute): void {
      if (busy() || route === state.route) return;
      inputChanged({ route });
    },
    setMode(mode: ImportMode): void {
      if (busy() || mode === state.mode) return;
      // The other way keeps what it had (switching back finds it again)
      inputChanged({ mode });
    },
    addFiles(picked: readonly File[]): void {
      if (busy() || !picked.length) return;
      const r = addYamlFiles(state.files, picked, limit);
      inputChanged({ files: r.files, selection: r.problems, mode: 'files' });
    },
    removeFile(id: string): void {
      if (busy()) return;
      inputChanged({ files: removeYamlFile(state.files, id), selection: [] });
    },
    setText(text: string): void {
      if (busy()) return;
      inputChanged({ text });
    },
    dismissSelection: () => set({ selection: [] }),
    /** From the preview back to the files and the text, to change something (they stay as they were) */
    backToInput(): void {
      if (busy()) return;
      inputChanged({});
    },

    /** Sends what was chosen for a preview: nothing is applied yet */
    async check(api: ImportApi = opts.api): Promise<void> {
      if (busy()) return;
      const ready = readyInput();
      if (!ready.ok) return;
      set({ stage: 'checking', progress: 0, error: null, stale: false, applyError: null, focused: null, excerpt: null });
      try {
        const preview = await api.preview(ready.input, (f) => set({ progress: f }));
        set({ stage: 'preview', preview, progress: null, understood: false, second: false, deletesConfirmed: false });
      } catch (e) {
        // The problems stay in the dialog with the files and the text (never an error dialog that closes it)
        set({ stage: 'input', progress: null, preview: null, error: errorInfo(e), issuesShown: YAML_IMPORT.issuesShown });
      }
    },

    showMoreIssues(): void {
      set({ issuesShown: state.issuesShown + YAML_IMPORT.issuesStep });
    },
    /** «View»: the place of a problem, inside the dialog (the file, its line and column, the lines around it) */
    async focusIssue(index: number): Promise<void> {
      const issue = state.error?.issues?.[index];
      if (!issue) return;
      // Hidden by «View more»: shown first, so the focused row exists
      const issuesShown = Math.max(state.issuesShown, index + 1);
      set({ focused: index, excerpt: null, issuesShown });
      if (!issue.line) return;
      const text = await sourceTextOf(issue.file ?? null);
      if (state.focused !== index) return;
      set({ excerpt: text === null ? { file: issue.file ?? null, line: issue.line, col: issue.col ?? 1, lines: [] } : sourceExcerpt(text, issue.line, issue.col ?? 1, issue.file ?? null) });
    },
    closeIssue: () => set({ focused: null, excerpt: null }),

    setUnderstood: (v: boolean) => set({ understood: v, second: v ? state.second : false }),
    askSecond(): void {
      if (state.understood) set({ second: true });
    },
    cancelSecond: () => set({ second: false }),
    setDeletesConfirmed: (v: boolean) => set({ deletesConfirmed: v }),

    /** Applies the preview with the confirmations it needs; the server checks them again */
    async apply(api: ImportApi = opts.api): Promise<boolean> {
      const p = state.preview;
      if (busy() || !p) return false;
      const extra = applyBodyFor(state);
      if (!extra) return false;
      set({ stage: 'applying', applyError: null });
      try {
        const r = await api.apply({ route: state.route, token: p.token, ...extra });
        await opts.onApplied(state.route, r);
        set({ stage: 'done' });
        return true;
      } catch (e) {
        const info = errorInfo(e);
        if (STALE_CODES.has(info.code)) set({ stage: 'input', preview: null, stale: true, applyError: info, second: false });
        else set({ stage: 'preview', applyError: info, second: false });
        return false;
      }
    },
  };
}

export type ImportSession = ReturnType<typeof createImportSession>;
