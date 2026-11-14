import { TAB_ICONS, TAB_LIMITS } from '@plan/config';
import { useState } from 'react';
import { useMemo } from 'react';
import { createTab, setLineTabs, setTabLines, updateTab } from '../../app/edits.ts';
import { usePlan } from '../../app/plan.ts';
import { none, useStore } from '../../app/store.ts';
import { closeDialog, openDialog } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { cssVars, laneVar } from '../../lib/colors.ts';
import { isIconName } from '../../lib/icons.ts';
import { TextField } from '../ui/Field.tsx';
import { Icon } from '../ui/Icon.tsx';
import { Busy } from '../ui/Lottie.tsx';
import { Modal } from '../ui/Modal.tsx';

/** Colours a tab may have (the same names as the lines) */
const TAB_COLORS = ['red', 'orange', 'amber', 'green', 'teal', 'sky', 'blue', 'violet', 'pink', 'gray'] as const;

/** A new tab, or the name, icon and colour of one */
export function TabDialog({ uid }: { uid: string | null }) {
  const { m } = useI18n();
  const tab = useStore((s) => (uid ? s.tabs.find((t) => t.uid === uid) : undefined));
  const [name, setName] = useState(tab?.name ?? '');
  const [icon, setIcon] = useState<string | null>(tab?.icon ?? 'star');
  const [color, setColor] = useState<string | null>(tab?.color ?? null);
  const [busy, setBusy] = useState(false);
  const clean = name.normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  const valid = clean.length > 0 && [...clean].length <= TAB_LIMITS.name;
  const save = async () => {
    if (!valid) return;
    setBusy(true);
    const r = uid ? await updateTab(uid, { name: clean, icon, color }) : await createTab(clean, icon, color);
    setBusy(false);
    if (r) closeDialog();
  };
  return (
    <Modal
      title={uid ? m.tabs.edit : m.tabs.add}
      icon="folder"
      size="md"
      onClose={closeDialog}
      locked={busy}
      actions={
        <>
          <button type="button" className="btn btn-text" onClick={closeDialog} disabled={busy}>
            {m.common.cancel}
          </button>
          <button type="submit" form="tab-form" className="btn btn-filled" disabled={busy || !valid}>
            {busy ? <Busy /> : <Icon name="check" />}
            {m.common.save}
          </button>
        </>
      }
    >
      <form
        id="tab-form"
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <p className="note">{m.tabs.hint}</p>
        <TextField label={m.tabs.name} value={name} onChange={setName} maxLength={TAB_LIMITS.name} autoFocus required />
        <fieldset className="icon-picker">
          <legend className="field-label">{m.tabs.icon}</legend>
          <div className="icon-grid">
            {TAB_ICONS.map((i) => (
              <button key={i} type="button" className="icon-choice" aria-pressed={icon === i} aria-label={i} onClick={() => setIcon(i)}>
                <Icon name={isIconName(i) ? i : 'folder'} />
              </button>
            ))}
          </div>
        </fieldset>
        <fieldset className="color-picker">
          <legend className="field-label">{m.tabs.color}</legend>
          <div className="chip-row">
            <button type="button" className="color-choice color-auto" aria-pressed={color === null} onClick={() => setColor(null)}>
              {m.editor.autoColor}
            </button>
            {TAB_COLORS.map((c) => (
              <button key={c} type="button" className="color-choice" data-color={c} aria-pressed={color === c} aria-label={m.colors[c]} title={m.colors[c]} onClick={() => setColor(c)} />
            ))}
          </div>
        </fieldset>
      </form>
    </Modal>
  );
}

/**
 * The lines of a tab, chosen from every line of the plan: the active ones first, the archived
 * ones at the end (an archived line shows in the tab once it is brought back).
 */
export function TabLinesDialog({ tabUid }: { tabUid: string }) {
  const { m } = useI18n();
  const plan = usePlan();
  const tab = useStore((s) => s.tabs.find((t) => t.uid === tabUid));
  const lineTabs = useStore((s) => s.lineTabs);
  const [picked, setPicked] = useState<string[]>(() => Object.entries(lineTabs).filter(([, tabs]) => tabs.includes(tabUid)).map(([line]) => line));
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const lanes = useMemo(() => (plan ? plan.lanes.filter((l) => !l.synthetic) : []), [plan]);
  if (!tab || !plan) return null;
  const q = query.trim().toLowerCase();
  const shown = lanes.filter((l) => !q || l.name.toLowerCase().includes(q) || l.id.toLowerCase().includes(q));
  const active = shown.filter((l) => !l.archived);
  const archived = shown.filter((l) => l.archived);
  const toggle = (uid: string) => setPicked((p) => (p.includes(uid) ? p.filter((x) => x !== uid) : [...p, uid]));
  const save = async () => {
    setBusy(true);
    const r = await setTabLines(tabUid, picked);
    setBusy(false);
    if (r) closeDialog();
  };
  const row = (l: (typeof lanes)[number]) => (
    <li key={l.uid}>
      <label className="check-row" style={cssVars({ lc: laneVar(l.id) })}>
        <input type="checkbox" checked={picked.includes(l.uid)} onChange={() => toggle(l.uid)} />
        <span className="line-badge">{l.id.slice(0, 6)}</span>
        <span className="min-w-0 flex-1">{l.name}</span>
        {l.archived && <Icon name="archive" className="text-muted" label={m.panels.archived} />}
      </label>
    </li>
  );
  return (
    <Modal
      title={m.tabs.linesTitle({ name: tab.name })}
      icon={isIconName(tab.icon) ? tab.icon : 'folder'}
      size="md"
      onClose={closeDialog}
      locked={busy}
      actions={
        <>
          <span className="muted small flex-1">{m.tabs.lines({ n: picked.length })}</span>
          <button type="button" className="btn btn-text" onClick={closeDialog} disabled={busy}>
            {m.common.cancel}
          </button>
          <button type="button" className="btn btn-filled" onClick={() => void save()} disabled={busy}>
            {busy ? <Busy /> : <Icon name="check" />}
            {m.common.save}
          </button>
        </>
      }
    >
      <div className="stack">
        <p className="note">{m.tabs.linesHint}</p>
        {lanes.length > 6 && <TextField label={m.common.search} type="search" value={query} onChange={setQuery} icon="search" spellCheck={false} />}
        {lanes.length === 0 && <p className="muted">{m.diagram.emptyHint}</p>}
        <ul className="check-list">{active.map(row)}</ul>
        {archived.length > 0 && (
          <>
            <p className="field-label">{m.panels.archived}</p>
            <ul className="check-list is-archived">{archived.map(row)}</ul>
          </>
        )}
      </div>
    </Modal>
  );
}

/** The tabs a line is in (besides the main tab, which always has every line) */
export function LineTabsDialog({ lineUid }: { lineUid: string }) {
  const { m } = useI18n();
  const plan = usePlan();
  const tabs = useStore((s) => s.tabs);
  const current = useStore((s) => s.lineTabs[lineUid] ?? none<string>());
  const [picked, setPicked] = useState<string[]>(() => [...current]);
  const [busy, setBusy] = useState(false);
  const lane = plan?.lanes.find((l) => l.uid === lineUid);
  if (!lane) return null;
  const toggle = (uid: string) => setPicked((p) => (p.includes(uid) ? p.filter((x) => x !== uid) : [...p, uid]));
  const save = async () => {
    setBusy(true);
    const r = await setLineTabs(lineUid, picked);
    setBusy(false);
    if (r) closeDialog();
  };
  return (
    <Modal
      title={m.tabs.assignTitle({ name: lane.name })}
      icon="folder"
      onClose={closeDialog}
      locked={busy}
      actions={
        <>
          <button type="button" className="btn btn-text" onClick={() => openDialog({ kind: 'tab', uid: null })} disabled={busy}>
            <Icon name="add" />
            {m.tabs.add}
          </button>
          <span className="flex-1" />
          <button type="button" className="btn btn-text" onClick={closeDialog} disabled={busy}>
            {m.common.cancel}
          </button>
          <button type="button" className="btn btn-filled" onClick={() => void save()} disabled={busy}>
            {busy ? <Busy /> : <Icon name="check" />}
            {m.common.save}
          </button>
        </>
      }
    >
      <div className="stack" style={cssVars({ lc: laneVar(lane.id) })}>
        <p className="note">{m.tabs.assignHint}</p>
        {tabs.length === 0 && <p className="muted">{m.tabs.none}</p>}
        <ul className="check-list">
          {tabs.map((t) => (
            <li key={t.uid}>
              <label className="check-row">
                <input type="checkbox" checked={picked.includes(t.uid)} onChange={() => toggle(t.uid)} />
                <Icon name={isIconName(t.icon) ? t.icon : 'folder'} />
                <span>{t.name}</span>
              </label>
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  );
}
