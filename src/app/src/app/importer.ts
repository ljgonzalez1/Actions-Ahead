import { FILE_LIMITS, YAML_IMPORT } from '@plan/config';
import type { ChangeItem, ChangeKind, IssueParams } from '@plan/core';
import { checkYamlByteLimit, cleanText, isBlankYaml, normalizeYamlFileName, orderParts } from '@plan/core/file';

/** What the clean-up of a pasted text fixed (fences, invisible characters, tabs, typographic quotes) */
export type TextNote = ReturnType<typeof cleanText>['notes'][number];

/**
 * Pure rules of the YAML importer (AP2_YAML_TXT, AP2_IMPORTACION_QA, AP2_CAMBIOS_EXTENDER,
 * AP2_SUBIDA_SALIR). The dialogs (views/dialogs/importer/*) only draw what these functions decide,
 * so every rule is tested without a browser.
 */

/** A YAML file chosen for an upload: the name shown is the normalised one (x.yaml.txt → x.yaml) */
export interface PickedYaml {
  /** Stable key of the row (the original name, unique after the collision check) */
  id: string;
  file: File;
  originalName: string;
  /** Normalised name (the one validated and shown) */
  name: string;
  /** The name changed when it was normalised (a «.txt» added by an editor) */
  renamed: boolean;
  sizeBytes: number;
}

/** Why a chosen file was not added (an error the person can act on; the other files stay) */
export type SelectionProblem =
  | { code: 'upload-extension'; params: { name: string } }
  | { code: 'upload-name-collision'; params: { name: string; other: string } }
  | { code: 'upload-too-large'; params: { max: number; file: string } }
  | { code: 'file-empty'; params: { name: string } };

/** What the picker accepts: YAML, and «.txt» so that «tasks.yaml.txt» can be chosen (a plain .txt is refused after) */
export const YAML_ACCEPT = '.yaml,.yml,.txt,application/yaml,application/x-yaml,text/yaml,text/x-yaml,text/plain';

/**
 * Adds chosen files to the ones already attached. Every name is normalised with the core's rule
 * (only a final «.txt» after «.yaml»/«.yml» is removed; any other «.txt» is refused), a name that
 * collides with another (after normalising, without case) is refused instead of replacing it, and
 * the bytes of the whole delivery stay within the limit (exactly the limit passes).
 */
export function addYamlFiles(current: readonly PickedYaml[], picked: readonly File[], limitBytes: number = FILE_LIMITS.yamlBytes): { files: PickedYaml[]; problems: SelectionProblem[] } {
  const files = [...current];
  const problems: SelectionProblem[] = [];
  const taken = new Map(files.map((f) => [f.name.toLowerCase(), f.originalName]));
  for (const file of picked) {
    const n = normalizeYamlFileName(file.name);
    if (!n.ok) {
      problems.push({ code: 'upload-extension', params: { name: file.name } });
      continue;
    }
    const other = taken.get(n.name.toLowerCase());
    if (other !== undefined) {
      problems.push({ code: 'upload-name-collision', params: { name: file.name, other } });
      continue;
    }
    if (file.size === 0) {
      problems.push({ code: 'file-empty', params: { name: file.name } });
      continue;
    }
    const bytes = checkYamlByteLimit([...files.map((f) => ({ name: f.name, sizeBytes: f.sizeBytes })), { name: n.name, sizeBytes: file.size }], limitBytes);
    if (!bytes.ok) {
      problems.push({ code: 'upload-too-large', params: { max: limitBytes, file: file.name } });
      continue;
    }
    taken.set(n.name.toLowerCase(), file.name);
    files.push({ id: file.name, file, originalName: file.name, name: n.name, renamed: n.changed, sizeBytes: file.size });
  }
  return { files, problems };
}

export function removeYamlFile(files: readonly PickedYaml[], id: string): PickedYaml[] {
  return files.filter((f) => f.id !== id);
}

/** The names of the files together (a split plan): the same check the server makes, before anything is sent */
export function checkPartNames(files: readonly PickedYaml[]): { ok: true; order: PickedYaml[] } | { ok: false; code: 'upload-names' | 'upload-parts' | 'upload-extension' | 'upload-name-collision'; params: IssueParams } {
  const r = orderParts(files.map((f) => ({ name: f.name, f })));
  if (!r.ok) return { ok: false, code: r.problem.code, params: r.problem.params };
  return { ok: true, order: r.files.map((x) => x.f) };
}

/** Pasted YAML, cleaned before it is sent (the server cleans it again): what was fixed is told to the person */
export interface PastedYaml {
  text: string;
  blank: boolean;
  notes: TextNote[];
  sizeBytes: number;
}

export function preparePastedYaml(raw: string): PastedYaml {
  const { text, notes } = cleanText(raw);
  return { text, blank: !text.trim() || isBlankYaml(text), notes, sizeBytes: new TextEncoder().encode(text).length };
}

/* ───────────── The whole list of changes (AP2_CAMBIOS_EXTENDER) ───────────── */

/** Kinds in the order the counters show them */
export const CHANGE_KINDS: readonly ChangeKind[] = ['create', 'change', 'delete', 'connect', 'disconnect', 'state', 'info'];

/** Every change of a preview: the complete list when the server sends it, else the short summary (without its «more» rows) */
export function listAllChanges(preview: { summary: { items: readonly ChangeItem[] }; changes?: readonly ChangeItem[] | null }): { items: ChangeItem[]; complete: boolean } {
  if (Array.isArray(preview.changes)) return { items: [...preview.changes], complete: true };
  const items = preview.summary.items.filter((i) => i.code !== 'more' && i.code !== 'nothing');
  const truncated = preview.summary.items.some((i) => i.code === 'more');
  return { items, complete: !truncated };
}

export function countChangesByKind(items: readonly ChangeItem[]): Record<ChangeKind, number> {
  const counts: Record<ChangeKind, number> = { create: 0, delete: 0, change: 0, connect: 0, disconnect: 0, state: 0, info: 0 };
  for (const it of items) counts[it.kind]++;
  return counts;
}

/** A row of the whole list: the heading of an element (changes of the same uid together) or one change */
export type ChangeRow = { type: 'group'; key: string; target: ChangeItem['target']; label: string; count: number } | { type: 'item'; key: string; item: ChangeItem; index: number; grouped: boolean };

const LABEL_PARAMS = ['title', 'name', 'to', 'from'] as const;

function labelOf(item: ChangeItem): string {
  for (const k of LABEL_PARAMS) {
    const v = item.params[k];
    if (typeof v === 'string' && v) return v;
  }
  return '';
}

/**
 * The rows of the whole list, filtered by kind: changes of the same element (same `params.uid`)
 * go together under one heading, in the order of their first change; changes without a uid stay
 * where they are. Every change appears exactly once.
 */
export function buildChangeRows(items: readonly ChangeItem[], kinds: ReadonlySet<ChangeKind> | null = null): ChangeRow[] {
  const shown = items.map((item, index) => ({ item, index })).filter((x) => !kinds || kinds.has(x.item.kind));
  const groups = new Map<string, Array<{ item: ChangeItem; index: number }>>();
  const order: Array<string | { item: ChangeItem; index: number }> = [];
  for (const x of shown) {
    const uid = x.item.params['uid'];
    if (typeof uid === 'string' && uid) {
      const g = groups.get(uid);
      if (g) g.push(x);
      else {
        groups.set(uid, [x]);
        order.push(uid);
      }
    } else order.push(x);
  }
  const rows: ChangeRow[] = [];
  for (const o of order) {
    if (typeof o !== 'string') {
      rows.push({ type: 'item', key: `i${o.index}`, item: o.item, index: o.index, grouped: false });
      continue;
    }
    const g = groups.get(o) ?? [];
    const first = g[0];
    if (!first) continue;
    if (g.length > 1) rows.push({ type: 'group', key: `g${o}`, target: first.item.target, label: labelOf(first.item), count: g.length });
    for (const x of g) rows.push({ type: 'item', key: `i${x.index}`, item: x.item, index: x.index, grouped: g.length > 1 });
  }
  return rows;
}

/** The rows a virtualised list draws: every row stays reachable by scrolling (fixed row height) */
export interface VirtualWindow {
  start: number;
  /** Exclusive */
  end: number;
  offsetPx: number;
  totalPx: number;
}

export function computeVirtualWindow(opts: { scrollTop: number; viewportPx: number; rowPx: number; total: number; overscan?: number }): VirtualWindow {
  const { rowPx, total } = opts;
  const overscan = opts.overscan ?? YAML_IMPORT.changeOverscanRows;
  const totalPx = Math.max(0, total * rowPx);
  if (total <= 0 || rowPx <= 0) return { start: 0, end: 0, offsetPx: 0, totalPx };
  const maxTop = Math.max(0, totalPx - opts.viewportPx);
  const top = Math.min(Math.max(0, opts.scrollTop), maxTop);
  const first = Math.floor(top / rowPx);
  const visible = Math.ceil(Math.max(opts.viewportPx, rowPx) / rowPx) + 1;
  const start = Math.max(0, first - overscan);
  const end = Math.min(total, first + visible + overscan);
  return { start, end, offsetPx: start * rowPx, totalPx };
}

/** Where to scroll so that row `index` is fully visible (null: it already is) */
export function scrollToReveal(index: number, opts: { scrollTop: number; viewportPx: number; rowPx: number }): number | null {
  const top = index * opts.rowPx;
  const bottom = top + opts.rowPx;
  if (top < opts.scrollTop) return top;
  if (bottom > opts.scrollTop + opts.viewportPx) return bottom - opts.viewportPx;
  return null;
}

/** Keyboard of the whole list: the next active row (Home, End, arrows, pages) */
export function moveActiveRow(key: string, active: number, total: number, pageRows: number): number | null {
  if (total <= 0) return null;
  const clamp = (n: number) => Math.min(total - 1, Math.max(0, n));
  switch (key) {
    case 'ArrowDown':
      return clamp(active + 1);
    case 'ArrowUp':
      return clamp(active - 1);
    case 'PageDown':
      return clamp(active + Math.max(1, pageRows));
    case 'PageUp':
      return clamp(active - Math.max(1, pageRows));
    case 'Home':
      return 0;
    case 'End':
      return total - 1;
    default:
      return null;
  }
}

/**
 * A long list read by pages as it is scrolled (the whole manifest of a preview: thousands of
 * changes). The first items come with the preview; a page is asked for once (a failed one can be
 * asked again); every index up to `total` stays reachable.
 */
export function createPagedList<T>(opts: { total: number; first: readonly T[]; pageSize: number; load: (offset: number, limit: number) => Promise<{ items: readonly T[] }> }) {
  const items: Array<T | undefined> = [...opts.first];
  const pending = new Set<number>();
  const failedPages = new Set<number>();
  const listeners = new Set<() => void>();
  let version = 0;
  const notify = () => {
    version++;
    for (const l of listeners) l();
  };
  const loadPage = async (page: number) => {
    if (pending.has(page)) return;
    pending.add(page);
    failedPages.delete(page);
    const offset = page * opts.pageSize;
    try {
      const r = await opts.load(offset, Math.min(opts.pageSize, opts.total - offset));
      r.items.forEach((it, i) => {
        if (offset + i < opts.total) items[offset + i] = it;
      });
    } catch {
      failedPages.add(page);
    } finally {
      pending.delete(page);
      notify();
    }
  };
  return {
    total: opts.total,
    get: (i: number): T | undefined => items[i],
    /** The version changes when new items arrive (for React to draw again) */
    version: () => version,
    failed: () => failedPages.size > 0,
    subscribe(l: () => void): () => void {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    /** Asks for the pages that hold [start, end) and are still missing */
    ensure(start: number, end: number): void {
      const from = Math.max(0, start);
      const to = Math.min(opts.total, end);
      for (let i = from; i < to; i++) {
        if (items[i] !== undefined) continue;
        const page = Math.floor(i / opts.pageSize);
        if (!pending.has(page) && !failedPages.has(page)) void loadPage(page);
        i = (page + 1) * opts.pageSize - 1;
      }
    },
    /** Asks again for the pages that failed */
    retry(): void {
      for (const p of [...failedPages]) void loadPage(p);
    },
  };
}

export type PagedList<T> = ReturnType<typeof createPagedList<T>>;

/* ───────────── Leaving a create/update flow before it is sent (AP2_SUBIDA_SALIR) ───────────── */

/** Every way a dialog can be closed */
export type ExitTrigger = 'close-button' | 'cancel' | 'escape' | 'backdrop' | 'back';

export interface ExitGuardState {
  /** The question «leave without sending?» is on the screen */
  asking: boolean;
  trigger: ExitTrigger | null;
  /** The flow ended (an import applied): it closes without asking */
  completed: boolean;
}

/**
 * The guard of a create/update dialog: closing it before sending always asks, even when nothing
 * was typed or attached; one question per attempt (another trigger while it is asked does nothing);
 * staying keeps everything; a completed flow closes by itself.
 */
export function createExitGuard(opts: { close: () => void; onChange?: (s: ExitGuardState) => void }) {
  let state: ExitGuardState = { asking: false, trigger: null, completed: false };
  const set = (patch: Partial<ExitGuardState>) => {
    state = { ...state, ...patch };
    opts.onChange?.(state);
  };
  return {
    get state(): ExitGuardState {
      return state;
    },
    /** A close was asked for: 'closed' (completed flow), 'asked' (the question opened) or 'pending' (it is already asked) */
    request(trigger: ExitTrigger): 'closed' | 'asked' | 'pending' {
      if (state.completed) {
        opts.close();
        return 'closed';
      }
      if (state.asking) return 'pending';
      set({ asking: true, trigger });
      return 'asked';
    },
    /** «Stay»: the dialog and everything in it remain */
    stay(): void {
      set({ asking: false, trigger: null });
    },
    /** «Leave»: the dialog closes (the draft of the request is kept by the drafts) */
    leave(): void {
      set({ asking: false, trigger: null });
      opts.close();
    },
    /** The flow ended well: later closes do not ask */
    complete(): void {
      set({ completed: true, asking: false, trigger: null });
    },
  };
}

export type ExitGuard = ReturnType<typeof createExitGuard>;
