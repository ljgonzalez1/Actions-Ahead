import { archiveNote } from '../../app/notes.ts';
import { NOTES } from '@plan/config';
import type { NoteInfo } from '@plan/core';
import { useStore } from '../../app/store.ts';
import { useEffect, useId, useRef, useState } from 'react';
import { addNote, editNote, loadNotes, noteFocused, removeNote, saveNote, useNotes } from '../../app/notes.ts';
import { useI18n } from '../../i18n/index.ts';
import { Icon } from '../ui/Icon.tsx';
import { IconButton } from '../ui/IconButton.tsx';
import { Busy } from '../ui/Lottie.tsx';

/**
 * Notes (APP_NOTAS): plain-text notes of the person, as many as needed, each saved with its
 * floppy-disk button. They belong to no plan, tab, line or step: changing or replacing the plan
 * never touches them.
 */
export default function NotesSection() {
  const { m } = useI18n();
  const s = useNotes();
  const uid = useStore((state) => state.session?.uid);
  const list = s.owner === uid ? s.list : null;
  useEffect(() => {
    void loadNotes();
  }, []);
  return (
    <div className="stack pb-6 notes">
      <p className="note">{m.notes.intro}</p>
      <button type="button" className="btn btn-tonal self-start" onClick={() => void addNote()}>
        <Icon name="add" />
        {m.notes.add}
      </button>
      {list === null ? (
        s.failed ? (
          <div className="callout callout-error" role="alert">
            <Icon name="error" />
            <span className="flex-1">{m.notes.loadFailed}</span>
            <button type="button" className="btn btn-text btn-sm" onClick={() => void loadNotes()}>
              {m.common.retry}
            </button>
          </div>
        ) : (
          <Busy className="busy-lg self-center" label={m.common.loading} />
        )
      ) : list.length === 0 ? (
        <div className="empty-state">
          <Icon name="note" size="2rem" />
          <p>{m.notes.empty}</p>
        </div>
      ) : (
        <ul className="notes-list" aria-label={m.notes.title}>
          {list.filter((note) => !note.archivedAt).map((note) => <NoteCard key={note.uid} note={note} />)}
        </ul>
      )}
      {list?.some((note) => note.archivedAt) && <details className="details">
        <summary>{m.nav.archive}</summary>
        <ul className="notes-list">{list.filter((note) => note.archivedAt).map((note) => <NoteCard key={note.uid} note={note} />)}</ul>
      </details>}
    </div>
  );
}

function NoteCard({ note }: { note: NoteInfo }) {
  const { m, fmt } = useI18n();
  const s = useNotes();
  const id = useId();
  const area = useRef<HTMLTextAreaElement>(null);
  const [asking, setAsking] = useState(false);
  const draft = s.drafts[note.uid];
  const text = draft ?? note.body;
  const dirty = draft !== undefined;
  const saving = !!s.saving[note.uid];
  const length = [...text].length;
  const over = length > NOTES.bodyMax;
  // A note just created: ready to type
  useEffect(() => {
    if (s.fresh !== note.uid) return;
    area.current?.focus();
    noteFocused();
  }, [s.fresh, note.uid]);
  const status = over ? m.errors['note-too-long']({ max: NOTES.bodyMax }) : saving ? m.common.saving : dirty ? m.notes.unsaved : m.notes.savedAt({ date: fmt.dateTime(note.updatedAt) });
  return (
    <li data-hotkey-editor className={`note-card ${dirty ? 'is-dirty' : ''}`}>
      <label htmlFor={id} className="sr-only">
        {m.notes.textLabel}
      </label>
      <textarea
        ref={area}
        id={id}
        className="note-text"
        value={text}
        placeholder={m.notes.placeholder}
        rows={3}
        spellCheck
        aria-invalid={over || undefined}
        onChange={(e) => editNote(note.uid, e.target.value)}
      />
      {asking ? (
        <div className="note-ask" role="group" aria-label={m.notes.deleteQuestion}>
          <p className="small flex-1">{m.notes.deleteQuestion}</p>
          <button type="button" className="btn btn-text btn-sm" onClick={() => setAsking(false)}>
            {m.common.cancel}
          </button>
          <button type="button" className="btn btn-filled btn-sm btn-danger" onClick={() => void removeNote(note.uid)}>
            {m.common.delete}
          </button>
        </div>
      ) : (
        <div className="note-foot">
          <span className={`small flex-1 ${over ? 'text-error' : dirty ? 'note-unsaved' : 'muted'}`} aria-live="polite">
            {status}
          </span>
          {saving ? <Busy /> : <IconButton data-hotkey-save icon="save" label={m.notes.save} tone={dirty ? 'tonal' : 'default'} disabled={!dirty || over} onClick={() => void saveNote(note.uid)} />}
          <IconButton icon={note.archivedAt ? 'refresh' : 'archive'} label={note.archivedAt ? m.panels.restore : m.nav.archive} disabled={dirty || saving} onClick={() => void archiveNote(note.uid, !note.archivedAt)} />
          <IconButton icon="del" label={m.notes.delete} onClick={() => setAsking(true)} />
        </div>
      )}
    </li>
  );
}
