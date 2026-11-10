import type { CompiledPlan } from '@plan/core';
import type { EditOp } from '@plan/core/edit';
import { findStep, type RepeatDoc } from '@plan/core/file';
import { v8Messages } from '@plan/i18n';
import { useMemo, useState } from 'react';
import { applyEdit } from '../../app/editing.ts';
import { useStore } from '../../app/store.ts';
import { closeEditor, confirmAction, openEditor } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { AttachmentList } from '../attachments/AttachmentList.tsx';
import { DateWindow } from './DateWindow.tsx';
import { DateInput } from './inputs.tsx';
import { dateFromDoc, dateToDoc, same } from './model.ts';
import { EditorShell } from './Shell.tsx';
import { useEditCheck } from './useEditCheck.ts';

type Occurrence = NonNullable<RepeatDoc['occurrences']>[number];
const first = (value: string | string[] | undefined) => Array.isArray(value) ? value[0] : value;

export function OccurrenceEditor({ plan, source, uid, ordinal, title }: {
  plan: CompiledPlan; source: string; uid: string; ordinal: number; title: string;
}) {
  const { m, locale } = useI18n();
  const labels = v8Messages(locale).schedule;
  const doc = useStore((s) => s.data?.document);
  const repeat = doc && findStep(doc, source)?.step.repeat;
  const rule = useMemo<RepeatDoc | null>(() => typeof repeat === 'number' ? { times: repeat } : repeat ?? null, [repeat]);
  const base = rule?.occurrences?.find((item) => item.n === ordinal)?.date;
  const [tab, setTab] = useState('dates');
  const [busy, setBusy] = useState(false);
  const [from, setFrom] = useState(() => dateFromDoc(typeof base === 'object' ? base.from : base));
  const [to, setTo] = useState(() => dateFromDoc(typeof base === 'object' ? base.to : undefined));
  const start = first(dateToDoc(from));
  const end = first(dateToDoc(to));
  const invalid = (from.mode !== 'none' && !start) || (to.mode !== 'none' && (!end || !start));
  const ops = useMemo((): EditOp[] | null => {
    if (!rule || invalid) return null;
    const original = rule.occurrences?.find((item) => item.n === ordinal);
    const date = start && end ? { from: start, to: end } : start;
    if (same(date, original?.date)) return null;
    const updated: Occurrence = { n: ordinal, ...(date ? { date } : {}), ...(original?.state !== undefined ? { state: original.state } : {}) };
    const occurrences = (rule.occurrences ?? []).filter((item) => item.n !== ordinal);
    if (updated.date || updated.state !== undefined) occurrences.push(updated);
    occurrences.sort((a, b) => a.n - b.n);
    return [{ op: 'step.update', uid: source, set: { repeat: { ...rule, occurrences } } }];
  }, [rule, invalid, ordinal, start, end, source]);
  const { issues, blocking, checking } = useEditCheck(ops);
  const editSeries = () => openEditor({ kind: 'step', uid: source });
  const save = async () => {
    if (!ops || busy || blocking.length || invalid) return;
    setBusy(true);
    try {
      if ((await applyEdit(ops, m.editor.saved)).ok) closeEditor();
    } finally {
      setBusy(false);
    }
  };
  return <EditorShell title={`${labels.occurrence} · ${title}`} icon="event"
    tabs={[{ id: 'dates', label: m.editor.sections.dates, icon: 'event' }, { id: 'files', label: m.editor.sections.files, icon: 'attachFile' }]}
    tab={tab} onTab={setTab} dirty={!!ops || invalid} checking={checking} busy={busy}
    blocking={blocking.length + Number(invalid)} issues={issues} onSave={() => void save()}
    extraActions={<button type="button" className="btn btn-text" disabled={busy} onClick={() => {
      if (!ops && !invalid) editSeries();
      else confirmAction({ title: m.editor.discard, message: m.editor.discardHint, confirm: labels.series, onConfirm: editSeries });
    }}>{labels.series}</button>}>
    {tab === 'dates' ? <div className="stack">
      <div className="grid-2">
        <DateInput label={m.editor.from} value={from} onChange={setFrom} plan={plan} self={plan.uidToId[uid] ?? null} />
        <DateInput label={m.editor.to} value={to} onChange={setTo} plan={plan} self={plan.uidToId[uid] ?? null} />
      </div>
      <DateWindow from={from} to={to} onChange={(a, b) => { setFrom(a); setTo(b); }} />
      {!rule && <p className="note">{m.common.none}</p>}
    </div> : <AttachmentList owner={uid} ownerKind="step" title={title} />}
  </EditorShell>;
}
