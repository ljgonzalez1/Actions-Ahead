import { NOTES } from '@plan/config';
import type { NoteInfo } from '@plan/core';
import { useEffect, useId, useRef, useState } from 'react';
import { addNote, archiveNote, editNote, loadArchivedNotes, loadNotes, noteFocused, removeNote, restoreNote, saveNote, useNotes } from '../../app/notes.ts';
import { useI18n } from '../../i18n/index.ts';
import { Icon } from '../ui/Icon.tsx';
import { IconButton } from '../ui/IconButton.tsx';
import { Busy } from '../ui/Lottie.tsx';

/**
 * Notes (APP_NOTAS): plain-text notes of the person, as many as needed, each saved with its
 * floppy-disk button. They belong to no plan, tab, line or step: changing or replacing the plan
 * never touches them. v0.8.1: a note can be archived and restored, keeping its text and identity.
 */
export default function NotesSection() {
  const { m } = useI18n();
  const t = m.areas.flows.notes;
  const s = useNotes();
  // v0.8.1: the active notes, or the archived ones (they keep their text and identity)
  const [view, setView] = useState<'active' | 'archived'>('active');
  useEffect(() => {
    void loadNotes();
  }, []);
  useEffect(() => {
    if (view === 'archived') void loadArchivedNotes();
  }, [view]);
  return (
    <div className="stack pb-6 notes">
      <p className="note">{m.notes.intro}</p>
      <div className="seg notes-tabs" role="tablist" aria-label={t.tabsLabel}>
        <button type="button" role="tab" id="notes-tab-active" aria-selected={view === 'active'} aria-controls="notes-panel-active" onClick={() => setView('active')}>
          <Icon name="note" />
          <span>{t.active}</span>
        </button>
        <button type="button" role="tab" id="notes-tab-archived" aria-selected={view === 'archived'} aria-controls="notes-panel-archived" onClick={() => setView('archived')}>
          <Icon name="archive" />
          <span>{t.archivedTab}</span>
        </button>
      </div>
      {view === 'archived' ? (
        <div id="notes-panel-archived" role="tabpanel" aria-labelledby="notes-tab-archived" className="stack-sm">
          <p className="note">{t.archivedHint}</p>
          {s.archived === null ? (
            s.archivedFailed ? (
              <div className="callout callout-error" role="alert">
                <Icon name="error" />
                <span className="flex-1">{m.notes.loadFailed}</span>
                <button type="button" className="btn btn-text btn-sm" onClick={() => void loadArchivedNotes()}>
                  {m.common.retry}
                </button>
              </div>
            ) : (
              <Busy className="busy-lg self-center" label={m.common.loading} />
            )
          ) : s.archived.length === 0 ? (
            <div className="empty-state">
              <Icon name="archive" size="2rem" />
              <p>{t.archivedEmpty}</p>
            </div>
          ) : (
            <ul className="notes-list" aria-label={t.archivedTab}>
              {s.archived.map((n) => (
                <ArchivedNoteCard key={n.uid} note={n} />
              ))}
            </ul>
          )}
        </div>
      ) : (
        <div id="notes-panel-active" role="tabpanel" aria-labelledby="notes-tab-active" className="stack">
          <button type="button" className="btn btn-tonal self-start" onClick={() => void addNote()}>
            <Icon name="add" />
            {m.notes.add}
          </button>
          {s.list === null ? (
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
          ) : s.list.length === 0 ? (
            <div className="empty-state">
              <Icon name="note" size="2rem" />
              <p>{m.notes.empty}</p>
            </div>
          ) : (
            <ul className="notes-list" aria-label={m.notes.title}>
              {s.list.map((n) => (
                <NoteCard key={n.uid} note={n} />
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

/** An archived note: its text as it was, read only, and «Restore» */
function ArchivedNoteCard({ note }: { note: NoteInfo }) {
  const { m, fmt } = useI18n();
  const t = m.areas.flows.notes;
  const s = useNotes();
  const moving = !!s.moving[note.uid];
  return (
    <li className="note-card note-archived">
      <p className="note-archived-text">{note.body || t.emptyNote}</p>
      <div className="note-foot">
        <span className="small flex-1 muted">{note.archivedAt ? t.archivedAt({ date: fmt.dateTime(note.archivedAt) }) : t.archivedTab}</span>
        {moving ? (
          <Busy />
        ) : (
          <button type="button" className="btn btn-tonal btn-sm" onClick={() => void restoreNote(note.uid)}>
            <Icon name="unarchive" />
            {t.restore}
          </button>
        )}
      </div>
    </li>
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
    <li className={`note-card ${dirty ? 'is-dirty' : ''}`}>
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
        onKeyDown={(e) => {
          // Ctrl+S / ⌘S saves the note being written
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
            e.preventDefault();
            void saveNote(note.uid);
          }
        }}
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
          {saving ? <Busy /> : <IconButton icon="save" label={m.notes.save} tone={dirty ? 'tonal' : 'default'} disabled={!dirty || over} onClick={() => void saveNote(note.uid)} />}
          {/* v0.8.1: archive keeps the text and the identity (what is typed is saved first) */}
          {s.moving[note.uid] ? <Busy /> : <IconButton icon="archive" label={m.areas.flows.notes.archive} disabled={over} onClick={() => void archiveNote(note.uid)} />}
          <IconButton icon="del" label={m.notes.delete} onClick={() => setAsking(true)} />
        </div>
      )}
    </li>
  );
}
