import { NOTES } from '@plan/config';
import type { NoteInfo } from '@plan/core';
import { cleanNoteText } from '@plan/core/policy';
import { useSyncExternalStore } from 'react';
import { t } from '../i18n/index.ts';
import { api } from './api.ts';
import { flowsApi } from './flowsApi.ts';
import { holdLeave } from './leave.ts';
import { cachedNotes, keepNotes } from './offline/snapshot.ts';
import { getState } from './store.ts';
import { changeFailed, errorInfo, showSnack } from './ui.ts';

/**
 * Notes of the person (APP_NOTAS), apart from the plan. The list comes from the server each time
 * the section opens, so the notes saved are there whenever the app is opened again. What is typed
 * and not saved yet stays in memory while the app is open (moving between sections keeps it), and
 * closing the page with unsaved text asks first. Saving is the floppy-disk button: a POST with the
 * text and the version it was read from. If another device saved the same note meanwhile, nothing
 * is overwritten: this text is kept as a new note.
 */

export interface NotesState {
  /** Whose notes these are (another account signing in starts again) */
  owner: string | null;
  /** null: not read yet */
  list: NoteInfo[] | null;
  loading: boolean;
  failed: boolean;
  /** Text typed and not saved, by uid */
  drafts: Readonly<Record<string, string>>;
  saving: Readonly<Record<string, boolean>>;
  /** A note just created (its text gets the focus) */
  fresh: string | null;
  /** v0.8.3 · archived notes (null: not read yet); they keep their text and uid, read only until restored */
  archived: NoteInfo[] | null;
  archivedLoading: boolean;
  archivedFailed: boolean;
  /** Notes being archived or restored (uid → true) */
  moving: Readonly<Record<string, boolean>>;
}

const EMPTY: NotesState = { owner: null, list: null, loading: false, failed: false, drafts: {}, saving: {}, fresh: null, archived: null, archivedLoading: false, archivedFailed: false, moving: {} };
let state: NotesState = EMPTY;
const listeners = new Set<() => void>();
let release: (() => void) | null = null;

function set(patch: Partial<NotesState>): void {
  state = { ...state, ...patch };
  // Unsaved text holds the closing of the page (moving inside the app keeps it)
  const dirty = Object.keys(state.drafts).length > 0;
  if (dirty && !release) release = holdLeave('draft');
  else if (!dirty && release) {
    release();
    release = null;
  }
  for (const l of listeners) l();
}

const without = <T>(o: Readonly<Record<string, T>>, key: string): Record<string, T> => {
  const out = { ...o };
  delete out[key];
  return out;
};

export function useNotes(): NotesState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
}

/** Reads the notes again (the ones of this account; drafts of this visit are kept) */
export async function loadNotes(): Promise<void> {
  const owner = getState().session?.uid ?? null;
  if (state.owner !== owner) set({ ...EMPTY, owner });
  if (state.loading) return;
  set({ loading: true, failed: false });
  try {
    const r = await api.notes();
    if (state.owner !== owner) return;
    // Drafts of notes that are gone are dropped
    const known = new Set(r.notes.map((n) => n.uid));
    const drafts = Object.fromEntries(Object.entries(state.drafts).filter(([uid]) => known.has(uid)));
    set({ list: r.notes, loading: false, drafts });
    // v0.8.3: kept with the offline copy of the plan
    keepNotes(r.notes);
  } catch {
    // v0.8.3 offline: the notes kept on this device (read only until the connection is back)
    const kept = cachedNotes();
    if (kept && state.owner === owner) set({ list: kept, loading: false, failed: false });
    else set({ loading: false, failed: true });
  }
}

/** What is typed in a note (kept until it is saved) */
export function editNote(uid: string, text: string): void {
  const note = state.list?.find((n) => n.uid === uid);
  set({ drafts: note && text === note.body ? without(state.drafts, uid) : { ...state.drafts, [uid]: text } });
}

export const noteFocused = (): void => set({ fresh: null });

export async function addNote(): Promise<void> {
  try {
    const r = await api.createNote('');
    set({ list: [r.note, ...(state.list ?? [])], fresh: r.note.uid });
  } catch (e) {
    changeFailed(e, t().notes.title);
  }
}

/** The floppy-disk button */
export async function saveNote(uid: string): Promise<void> {
  const note = state.list?.find((n) => n.uid === uid);
  const draft = state.drafts[uid];
  if (!note || draft === undefined || state.saving[uid]) return;
  const body = cleanNoteText(draft);
  if ([...body].length > NOTES.bodyMax) {
    showSnack(t().errors['note-too-long']({ max: NOTES.bodyMax }), undefined, 'error');
    return;
  }
  set({ saving: { ...state.saving, [uid]: true } });
  try {
    const r = await api.saveNote(uid, body, note.updatedAt);
    // Text typed while it was being saved stays as a draft
    const typed = state.drafts[uid];
    set({ list: (state.list ?? []).map((n) => (n.uid === uid ? r.note : n)), drafts: typed === undefined || typed === draft || typed === r.note.body ? without(state.drafts, uid) : state.drafts });
    showSnack(t().notes.saved);
  } catch (e) {
    if (errorInfo(e).code === 'note-changed') await keepApart(uid, body);
    else changeFailed(e, t().notes.title);
  } finally {
    set({ saving: without(state.saving, uid) });
  }
}

/** Saved meanwhile from another device: this text becomes a note of its own (nothing is lost) */
async function keepApart(uid: string, body: string): Promise<void> {
  try {
    await api.createNote(body);
    const r = await api.notes();
    set({ list: r.notes, drafts: without(state.drafts, uid) });
    showSnack(t().notes.keptApart, undefined, 'warn');
  } catch (e) {
    changeFailed(e, t().notes.title);
  }
}

export async function removeNote(uid: string): Promise<void> {
  try {
    await api.deleteNote(uid);
  } catch (e) {
    // Already gone: the same result
    if (errorInfo(e).code !== 'note-not-found') {
      changeFailed(e, t().notes.title);
      return;
    }
  }
  set({ list: (state.list ?? []).filter((n) => n.uid !== uid), drafts: without(state.drafts, uid) });
  showSnack(t().notes.deleted);
}

/* ───────────── v0.8.3 · archive and restore (the same uid, the same text) ───────────── */

const byNewest = (a: NoteInfo, b: NoteInfo): number => Date.parse(b.archivedAt ?? b.updatedAt) - Date.parse(a.archivedAt ?? a.updatedAt);

/** Reads the archived notes of this account */
export async function loadArchivedNotes(): Promise<void> {
  const owner = getState().session?.uid ?? null;
  if (state.owner !== owner) set({ ...EMPTY, owner });
  if (state.archivedLoading) return;
  set({ archivedLoading: true, archivedFailed: false });
  try {
    const r = await flowsApi.notes(true);
    if (state.owner !== owner) return;
    set({ archived: [...r.notes].sort(byNewest), archivedLoading: false });
  } catch {
    if (state.owner === owner) set({ archivedLoading: false, archivedFailed: true });
  }
}

/**
 * Archives a note: what is typed and not saved is saved first (nothing is lost); if that fails, the
 * note is not archived. Returns whether it was archived.
 */
export async function archiveNote(uid: string): Promise<boolean> {
  if (state.moving[uid]) return false;
  if (state.drafts[uid] !== undefined) {
    await saveNote(uid);
    if (state.drafts[uid] !== undefined) {
      showSnack(t().areas.flows.notes.saveFirst, undefined, 'warn');
      return false;
    }
  }
  set({ moving: { ...state.moving, [uid]: true } });
  try {
    const r = await flowsApi.archiveNote(uid);
    const note = { ...r.note, archivedAt: r.note.archivedAt ?? new Date().toISOString() };
    set({ list: (state.list ?? []).filter((n) => n.uid !== uid), archived: state.archived ? [note, ...state.archived.filter((n) => n.uid !== uid)].sort(byNewest) : null });
    showSnack(t().areas.flows.notes.archived, { label: t().areas.flows.notes.undo, run: () => void restoreNote(uid) });
    return true;
  } catch (e) {
    if (errorInfo(e).code === 'note-not-found') set({ list: (state.list ?? []).filter((n) => n.uid !== uid) });
    else changeFailed(e, t().notes.title);
    return false;
  } finally {
    set({ moving: without(state.moving, uid) });
  }
}

/** Restores an archived note to the active ones, with its text and identity */
export async function restoreNote(uid: string): Promise<boolean> {
  if (state.moving[uid]) return false;
  set({ moving: { ...state.moving, [uid]: true } });
  try {
    const r = await flowsApi.restoreNote(uid);
    const note = { ...r.note, archivedAt: null };
    set({ archived: state.archived ? state.archived.filter((n) => n.uid !== uid) : null, list: state.list ? [note, ...state.list.filter((n) => n.uid !== uid)] : null });
    showSnack(t().areas.flows.notes.restored);
    return true;
  } catch (e) {
    if (errorInfo(e).code === 'note-not-found') set({ archived: (state.archived ?? []).filter((n) => n.uid !== uid) });
    else changeFailed(e, t().notes.title);
    return false;
  } finally {
    set({ moving: without(state.moving, uid) });
  }
}
