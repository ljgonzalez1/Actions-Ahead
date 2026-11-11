import { doneUidsFromEvaluation, groupAggregates, groupDescendants, hierarchyChildren } from '@plan/core';
import type { EditOp } from '@plan/core/edit';
import type { LineDoc, PlanDocument } from '@plan/core/file';
import { useMemo, useState } from 'react';
import { applyEdit } from '../../app/editing.ts';
import { useEvaluation } from '../../app/plan.ts';
import { useStore } from '../../app/store.ts';
import { confirmAction, openEditor, openNode } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { flatChildren, locationOptions, progressText, visibleChildren } from '../../lib/groupHierarchy.ts';
import { groupLabels } from '../../lib/groupLabels.ts';
import { Icon } from '../ui/Icon.tsx';
import { SelectField, TextField } from '../ui/Field.tsx';

/** AP2_SUBOBJ_EDITOR. The SAME UID operations are used from simple and advanced editing.
 * Changes are checked by planEdit on both client and server; the backend never trusts this UI.
 * The preview is deliberately explicit about the subtree and permanent progress identities.
 */
export function GroupManager({ lineUid, compact = false }: { lineUid: string; compact?: boolean }) {
  const { locale, m } = useI18n();
  const w = groupLabels(locale);
  const doc = useStore((s) => s.data?.document);
  const plan = useStore((s) => s.data?.plan);
  const ev = useEvaluation();
  const readOnly = useStore((s) => s.share !== null || s.conn !== 'live');
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [parent, setParent] = useState('');
  const [selected, setSelected] = useState('');
  const [targetLine, setTargetLine] = useState(lineUid);
  const [targetParent, setTargetParent] = useState('');
  const [renameDraft, setRenameDraft] = useState('');
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());

  const line = doc?.lines.find((l) => l.uid === lineUid);
  const rows = useMemo(() => line ? flatChildren(line) : [], [line]);
  const visibleRows = useMemo(() => visibleChildren(rows, collapsed), [rows, collapsed]);
  const toggleCollapsed = (uid: string) => setCollapsed((previous) => {
    const next = new Set(previous);
    if (next.has(uid)) next.delete(uid);
    else next.add(uid);
    return next;
  });
  const aggregates = useMemo(() => doc && ev ? groupAggregates(doc, doneUidsFromEvaluation(doc, ev)) : new Map(), [doc, ev]);
  const selectedItem = useMemo(() => {
    if (!doc || !selected) return null;
    for (const l of doc.lines) {
      const group = (l.groups ?? []).find((g) => g.uid === selected);
      if (group) return { kind: 'group' as const, line: l, uid: selected, name: group.name, parent: group.parent ?? null };
      const step = l.steps.find((s) => s.uid === selected);
      if (step) return { kind: 'step' as const, line: l, uid: selected, name: step.title, parent: step.group ?? null };
    }
    return null;
  }, [doc, selected]);
  const forbidden = useMemo(() => selectedItem?.kind === 'group' ? groupDescendants(selectedItem.line, selectedItem.uid) : new Set<string>(), [selectedItem]);
  const destination = doc?.lines.find((l) => l.uid === targetLine);
  const destinationOptions = doc ? locationOptions(doc, targetLine, forbidden) : [];
  const invalid = !destination || (selectedItem?.kind === 'group' && targetParent && forbidden.has(targetParent)) || !!(targetParent && !destinationOptions.some((o) => o.value === targetParent));
  const inCurrent = selectedItem?.line.uid === targetLine && (selectedItem.parent ?? '') === targetParent;
  const movedGroups = selectedItem?.kind === 'group' ? forbidden.size : 0;
  const movedSteps = selectedItem?.kind === 'group' ? selectedItem.line.steps.filter((s) => !!s.group && forbidden.has(s.group)).length : selectedItem ? 1 : 0;
  const selectedPath = selectedItem ? `${selectedItem.line.name} › ${selectedItem.name}` : '';
  const targetPath = destination ? `${destination.name} › ${targetParent ? destination.groups?.find((g) => g.uid === targetParent)?.name ?? '' : w.root}` : '';
  const preview = `${selectedPath} → ${targetPath}\n${w.descendants}: ${movedGroups} · ${w.tasks}: ${movedSteps}\n${w.unchanged}`;

  const apply = async (ops: EditOp[]) => {
    if (busy || readOnly) return;
    setBusy(true);
    try { await applyEdit(ops, w.saved); }
    finally { setBusy(false); }
  };
  const focus = (uid: string, l: LineDoc, parentUid: string | null, label: string) => {
    setSelected(uid);
    setTargetLine(l.uid);
    setTargetParent(parentUid ?? '');
    setRenameDraft(label);
  };
  const reorder = (uid: string, dir: number, parentUid: string | null) => {
    if (!line) return;
    const current = hierarchyChildren(line, parentUid).map((c) => c.uid);
    const i = current.indexOf(uid), j = i + dir;
    if (i < 0 || j < 0 || j >= current.length) return;
    [current[i], current[j]] = [current[j]!, current[i]!];
    void apply([{ op: 'group.reorder', line: line.uid, parent: parentUid, order: current }]);
  };
  const chooseMove = () => {
    if (!selectedItem || invalid || inCurrent || readOnly) return;
    const operation: EditOp = selectedItem.kind === 'group'
      ? { op: 'group.move', uid: selectedItem.uid, line: targetLine, parent: targetParent || null }
      : { op: 'step.move', uid: selectedItem.uid, line: targetLine, group: targetParent || null };
    confirmAction({ title: w.preview, message: preview, confirm: w.move, onConfirm: () => { void apply([operation]); setSelected(''); } });
  };
  const deleteGroup = () => {
    if (!selectedItem || selectedItem.kind !== 'group' || readOnly) return;
    confirmAction({ title: w.delete, message: `${selectedItem.name}. ${w.deleteHint}`, confirm: w.delete, danger: true, onConfirm: () => { void apply([{ op: 'group.delete', uid: selectedItem.uid }]); setSelected(''); } });
  };
  if (!line || !doc) return null;
  return <div className={`group-editor ${compact ? 'group-editor-compact' : ''}`}>
    <h3>{w.title}</h3>
    <p className="field-hint">{w.unchanged}</p>
    <form className="group-create form-grid" onSubmit={(e) => {
      e.preventDefault();
      const trimmed = name.trim();
      if (!trimmed || readOnly) return;
      void apply([{ op: 'group.create', line: line.uid, group: { name: trimmed, ...(parent ? { parent } : {}) } }]);
      setName('');
    }}>
      <TextField label={w.name} value={name} onChange={setName} required maxLength={255} />
      <SelectField label={w.parent} value={parent} onChange={setParent} options={[{ value: '', label: w.root }, ...locationOptions(doc, line.uid)]} />
      <button type="submit" className="btn btn-tonal span-2" disabled={busy || readOnly || !name.trim()}><Icon name="add" />{w.create}</button>
    </form>
    <ul className="group-tree" aria-label={w.title}>
      {visibleRows.map((item) => {
        const siblings = hierarchyChildren(line, item.parent).map((c) => c.uid);
        const pos = siblings.indexOf(item.uid);
        const g = item.kind === 'group' ? aggregates.get(item.uid) : null;
        const step = item.kind === 'step' ? line.steps.find((s) => s.uid === item.uid) : null;
        return <li key={item.uid} className="group-tree-row" style={{ paddingInlineStart: `${Math.min(item.depth, 16) * 1.1}rem` }}>
          {item.kind === 'group' && <button className="icon-btn" type="button"
            aria-label={`${collapsed.has(item.uid) ? w.expand : w.collapse}: ${item.name}`}
            aria-expanded={!collapsed.has(item.uid)}
            onClick={() => toggleCollapsed(item.uid)}
          ><Icon name={collapsed.has(item.uid) ? 'chevronRight' : 'expandMore'} /></button>}
          <button type="button" aria-pressed={selected === item.uid} className={`btn btn-text group-tree-main ${selected === item.uid ? 'is-selected' : ''}`} onClick={() => focus(item.uid, line, item.parent, item.name)}>
            <Icon name={item.kind === 'group' ? 'folder' : 'checkbox'} />
            <span className="min-w-0 flex-1">{item.name}</span>
            {g && <span className="muted small">{progressText(g)}</span>}
          </button>
          {step && plan && <button className="icon-btn" type="button" title={m.common.open} aria-label={`${m.common.open}: ${item.name}`} onClick={() => { const id = plan.uidToId[step.uid]; if (id) openNode(id, { sheet: true }); }}><Icon name="info" /></button>}
          {item.kind === 'group' && <button className="icon-btn" type="button" title={w.createChild} aria-label={`${w.createChild}: ${item.name}`} onClick={() => setParent(item.uid)}><Icon name="add" /></button>}
          <button className="icon-btn" type="button" disabled={busy || readOnly || pos <= 0} aria-label={`${w.up}: ${item.name}`} onClick={() => reorder(item.uid, -1, item.parent)}><Icon name="expandLess" /></button>
          <button className="icon-btn" type="button" disabled={busy || readOnly || pos >= siblings.length - 1} aria-label={`${w.down}: ${item.name}`} onClick={() => reorder(item.uid, +1, item.parent)}><Icon name="expandMore" /></button>
        </li>;
      })}
      {!rows.length && <li className="muted small">{w.empty}</li>}
    </ul>
    {selectedItem && <section className="group-move stack-sm" aria-label={w.preview}>
      <h4>{w.preview}: {selectedItem.name}</h4>
      {selectedItem.kind === 'group' && <div className="form-grid">
        <TextField label={w.name} value={renameDraft} onChange={setRenameDraft} />
        <button type="button" className="btn btn-tonal self-end" disabled={busy || readOnly || !renameDraft.trim() || renameDraft === selectedItem.name} onClick={() => void apply([{ op: 'group.update', uid: selectedItem.uid, set: { name: renameDraft.trim() } }])}>{w.editName}</button>
      </div>}
      <div className="form-grid">
        <SelectField label={w.targetLine} value={targetLine} onChange={(v) => { setTargetLine(v); setTargetParent(''); }} options={doc.lines.map((l) => ({ value: l.uid, label: l.name }))} />
        <SelectField label={w.target} value={targetParent} onChange={setTargetParent} options={[{ value: '', label: w.root }, ...destinationOptions]} />
      </div>
      <p className="field-hint group-preview" aria-live="polite">{invalid ? w.invalid : preview}</p>
      <div className="chip-row">
        <button type="button" className="btn btn-filled btn-sm" disabled={busy || readOnly || invalid || inCurrent} onClick={chooseMove}>{w.move}</button>
        {selectedItem.kind === 'group' && <button type="button" className="btn btn-outlined btn-sm text-error" disabled={busy || readOnly} onClick={deleteGroup}>{w.delete}</button>}
        {selectedItem.kind === 'step' && <button type="button" className="btn btn-text btn-sm" onClick={() => openEditor({ kind: 'step', uid: selectedItem.uid })}>{m.common.edit}</button>}
      </div>
    </section>}
  </div>;
}
