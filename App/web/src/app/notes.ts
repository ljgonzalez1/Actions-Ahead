import { NOTES } from '@plan/config';
import type { NoteInfo } from '@plan/core';
import { cleanNoteText } from '@plan/core/policy';
import { useSyncExternalStore } from 'react';
import { t } from '../i18n/index.ts';
import { api } from './api.ts';
import { authRequestGeneration } from './http.ts';
import { holdLeave } from './leave.ts';
import { getState, useStore } from './store.ts';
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
}

const EMPTY: NotesState = { owner: null, list: null, loading: false, failed: false, drafts: {}, saving: {}, fresh: null };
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

function noteSession(owner = state.owner) {
  const generation = authRequestGeneration();
  return () => owner !== null && getState().session?.uid === owner && state.owner === owner && generation === authRequestGeneration();
}

export function clearNotes(): void {
  if (state !== EMPTY && state.owner !== null) set(EMPTY);
}

export function useNotes(): NotesState {
  const owner = useStore((s) => s.session?.uid);
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state.owner === owner ? state : EMPTY,
  );
}

/** Reads the notes again (the ones of this account; drafts of this visit are kept) */
export async function loadNotes(): Promise<void> {
  const owner = getState().session?.uid ?? null;
  if (state.owner !== owner) set({ ...EMPTY, owner });
  const current = noteSession(owner);
  if (!current() || state.loading) return;
  set({ loading: true, failed: false });
  try {
    const r = await api.notes();
    if (!current()) return;
    // Drafts of notes that are gone are dropped
    const known = new Set(r.notes.map((n) => n.uid));
    const drafts = Object.fromEntries(Object.entries(state.drafts).filter(([uid]) => known.has(uid)));
    set({ list: r.notes, loading: false, drafts });
  } catch {
    if (current()) set({ loading: false, failed: true });
  }
}

/** What is typed in a note (kept until it is saved) */
export function editNote(uid: string, text: string): void {
  if (!noteSession()()) return;
  const note = state.list?.find((n) => n.uid === uid);
  set({ drafts: note && text === note.body ? without(state.drafts, uid) : { ...state.drafts, [uid]: text } });
}

export const noteFocused = (): void => set({ fresh: null });

export async function addNote(): Promise<void> {
  const current = noteSession();
  if (!current()) return;
  try {
    const r = await api.createNote('');
    if (current()) set({ list: [r.note, ...(state.list ?? [])], fresh: r.note.uid });
  } catch (e) {
    if (current()) changeFailed(e, t().notes.title);
  }
}

/** The floppy-disk button */
export async function saveNote(uid: string): Promise<void> {
  const current = noteSession();
  const note = state.list?.find((n) => n.uid === uid);
  const draft = state.drafts[uid];
  if (!current() || !note || draft === undefined || state.saving[uid]) return;
  const body = cleanNoteText(draft);
  if ([...body].length > NOTES.bodyMax) {
    showSnack(t().errors['note-too-long']({ max: NOTES.bodyMax }), undefined, 'error');
    return;
  }
  set({ saving: { ...state.saving, [uid]: true } });
  try {
    const r = await api.saveNote(uid, body, note.updatedAt);
    if (!current()) return;
    // Text typed while it was being saved stays as a draft
    const typed = state.drafts[uid];
    set({ list: (state.list ?? []).map((n) => (n.uid === uid ? r.note : n)), drafts: typed === undefined || typed === draft || typed === r.note.body ? without(state.drafts, uid) : state.drafts });
    showSnack(t().notes.saved);
  } catch (e) {
    if (!current()) return;
    if (errorInfo(e).code === 'note-changed') await keepApart(uid, body, current);
    else changeFailed(e, t().notes.title);
  } finally {
    if (current()) set({ saving: without(state.saving, uid) });
  }
}

/** Saved meanwhile from another device: this text becomes a note of its own (nothing is lost) */
async function keepApart(uid: string, body: string, current: () => boolean): Promise<void> {
  try {
    await api.createNote(body);
    if (!current()) return;
    const r = await api.notes();
    if (!current()) return;
    set({ list: r.notes, drafts: without(state.drafts, uid) });
    showSnack(t().notes.keptApart, undefined, 'warn');
  } catch (e) {
    if (current()) changeFailed(e, t().notes.title);
  }
}

export async function removeNote(uid: string): Promise<void> {
  const current = noteSession();
  if (!current()) return;
  try {
    await api.deleteNote(uid);
  } catch (e) {
    // Already gone: the same result
    if (!current()) return;
    if (errorInfo(e).code !== 'note-not-found') {
      changeFailed(e, t().notes.title);
      return;
    }
  }
  if (!current()) return;
  set({ list: (state.list ?? []).filter((n) => n.uid !== uid), drafts: without(state.drafts, uid) });
  showSnack(t().notes.deleted);
}

export async function archiveNote(uid: string, archived: boolean): Promise<void> {
  const owner = state.owner;
  try {
    const { note } = await api.archiveNote(uid, archived);
    if (getState().session?.uid !== owner || state.owner !== owner) return;
    set({ list: state.list?.map((entry) => entry.uid === uid ? note : entry) ?? null });
  } catch (error) {
    changeFailed(error, t().nav.notes);
  }
}
