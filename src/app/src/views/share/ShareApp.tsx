import type { EventCategory } from '@plan/config';
import { sanitizeCategories } from '../../lib/categories.ts';
import '../../styles/views.css';
import { checklistLeaves, type ChecklistItem } from '@plan/core';
import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { openTab } from '../../app/account.ts';
import { exportDiagramPng } from '../../app/exporter.ts';
import { useEvaluation, usePlan } from '../../app/plan.ts';
import { getState, useStore } from '../../app/store.ts';
import { clearSelection, closeSheet } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { cssVars, laneStyleSheet, laneVar } from '../../lib/colors.ts';
import { statusIcon, statusLine } from '../../lib/describe.ts';
import { isIconName } from '../../lib/icons.ts';
import { Diagram } from '../diagram/Diagram.tsx';
import type { Insets } from '../diagram/usePanZoom.ts';
import { Logo } from '../shell/Logo.tsx';
import { useCompact } from '../shell/useCompact.ts';
import { Segmented } from '../ui/Field.tsx';
import { Icon } from '../ui/Icon.tsx';
import { IconButton } from '../ui/IconButton.tsx';
import { Busy } from '../ui/Lottie.tsx';
import { Markdown } from '../ui/Markdown.tsx';
import { ScrollRow } from '../ui/ScrollRow.tsx';

const AgendaView = lazy(() => import('../agenda/AgendaView.tsx'));

/**
 * What a shared link shows (APP_LECTURA): the real diagram and a simpler calendar of the tabs of
 * the link, read only — no editing, no checking, no files. It follows the owner's changes; when
 * the link is revoked or expires, the plan leaves the screen.
 */

/** v0.8.1: the categories of core's classification hidden in the calendar of a shared link (this browser) */
const FILTERS_KEY = 'ap:share-calendar-hide';

function loadHidden(): EventCategory[] {
  try {
    return sanitizeCategories(JSON.parse(localStorage.getItem(FILTERS_KEY) ?? '[]') as unknown);
  } catch {
    return [];
  }
}

function saveHidden(h: EventCategory[]): void {
  try {
    localStorage.setItem(FILTERS_KEY, JSON.stringify(h));
  } catch {
    /* kept while the page is open */
  }
}

export default function ShareApp() {
  const { m, fmt } = useI18n();
  const share = useStore((s) => s.share);
  const plan = usePlan();
  const ev = useEvaluation();
  const compact = useCompact();
  const tabs = useStore((s) => s.tabs);
  const tab = useStore((s) => s.prefs.tab);
  const sheetOpen = useStore((s) => s.sheetOpen && !!s.selected);
  const [view, setView] = useState<'diagram' | 'calendar'>('diagram');
  const [hidden, setHidden] = useState<EventCategory[]>(loadHidden);
  const insets = useCallback((): Insets => ({ top: 0, right: 0, bottom: 0, left: 0 }), []);
  // Escape closes the sheet of a step
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && getState().sheetOpen) clearSelection();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (!share || share.status === 'loading')
    return (
      <div className="center-screen">
        <Busy className="busy-lg" label={m.common.loading} />
      </div>
    );
  if (share.status === 'gone' || !plan || !ev)
    return (
      <div className="center-screen">
        <div className="empty-card">
          <Icon name="lock" size="2.5rem" />
          <h1>{m.share.goneTitle}</h1>
          <p>{m.share.goneBody}</p>
        </div>
      </div>
    );

  const s = m.share;
  return (
    <div className={`share-app ${compact ? 'is-compact' : ''}`}>
      <style>{laneStyleSheet(plan.lanes)}</style>
      <header className="share-top glass-strong">
        <div className="share-head">
          <Logo className="share-logo" />
          <div className="min-w-0 flex-1">
            <h1 className="share-title">{plan.title}</h1>
            <p className="share-sub">
              <span className="tag">
                <Icon name="visibility" /> {s.readOnly}
              </span>
              {share.label && <span className="share-label">{share.label}</span>}
              {share.expiresAt && <span className="share-expiry">{s.until({ date: fmt.dateTime(share.expiresAt) })}</span>}
            </p>
          </div>
          {view === 'diagram' && <IconButton icon="image" label={m.exportPng.button} onClick={() => void exportDiagramPng()} />}
        </div>
        <div className="share-bar">
          {(share.all || tabs.length > 1) && (
            <ScrollRow outerClassName="tabbar-row" className="tabbar" role="tablist" aria-label={m.tabs.title} elastic>
              {share.all && (
                <button type="button" role="tab" aria-selected={tab === null} className="tab-chip tab-main" onClick={() => openTab(null)}>
                  <Icon name="layers" />
                  <span>{m.tabs.main}</span>
                </button>
              )}
              {tabs.map((t) => (
                <button key={t.uid} type="button" role="tab" aria-selected={tab === t.uid} className="tab-chip" data-color={t.color ?? undefined} onClick={() => openTab(t.uid)}>
                  <Icon name={isIconName(t.icon) ? t.icon : 'folder'} />
                  <span>{t.name}</span>
                </button>
              ))}
            </ScrollRow>
          )}
          <Segmented
            label={s.views}
            value={view}
            onChange={setView}
            iconsOnly={compact}
            options={[
              { value: 'diagram', label: m.nav.diagram, icon: 'route' },
              {
                value: 'calendar',
                label: m.nav.calendar,
                icon: 'calendarMonth',
              },
            ]}
          />
        </div>
      </header>
      <main className="share-main">
        {view === 'calendar' ? (
          <Suspense fallback={<Busy className="busy-lg" />}>
            <AgendaView
              plan={plan}
              ev={ev}
              compact={compact}
              simple
              filters={{
                hidden,
                set: (h) => {
                  setHidden(h);
                  saveHidden(h);
                },
              }}
            />
          </Suspense>
        ) : (
          <Diagram key={plan.uid} plan={plan} ev={ev} insets={insets} compact={compact} />
        )}
      </main>
      {sheetOpen && <ShareSheet compact={compact} />}
    </div>
  );
}

/** A step, read only: what it is, how it is going, its dates, its description and its checklist */
function ShareSheet({ compact }: { compact: boolean }) {
  const { m, fmt } = useI18n();
  const plan = usePlan();
  const ev = useEvaluation();
  const selected = useStore((s) => s.selected);
  const node = selected ? plan?.nodes[selected] : undefined;
  const ne = selected ? ev?.nodes[selected] : undefined;
  if (!plan || !ev || !node || !ne || node.kind === 'start') return null;
  const lane = plan.lanes.find((l) => l.id === node.lane);
  const t = ne.timing;
  const dates: Array<[string, string]> = [];
  const when = (r: { date: Date; dateOnly: boolean }) => (r.dateOnly ? fmt.date(r.date) : fmt.dateTime(r.date));
  if (t.scheduled) dates.push([m.sheet.date, when(t.scheduled)]);
  if (t.due) dates.push([m.editor.due, when(t.due)]);
  if (t.hard) dates.push([m.editor.deadline, when(t.hard)]);
  const done = new Set(ne.record.checklist ?? []);
  const items = (list: readonly ChecklistItem[]) => (
    <ul className="checklist">
      {list.map((i) => {
        const leaves = checklistLeaves([i]);
        const ok = leaves.every((l) => done.has(l));
        return (
          <li key={i.id} className={`checklist-row ${ok ? 'is-done' : ''}`}>
            <Icon name={ok ? 'checkbox' : 'circle'} />
            <span>{i.text}</span>
            {i.items.length > 0 && items(i.items)}
          </li>
        );
      })}
    </ul>
  );
  const body = (
    <section aria-label={node.title} style={cssVars({ lc: laneVar(node.lane) })} className={`node-sheet ${compact ? 'node-sheet-compact' : 'node-sheet-docked share-sheet'}`}>
      {compact && <span className="sheet-grip" aria-hidden="true" />}
      <div className="sheet-head">
        <div className="min-w-0 flex-1">
          <p className="sheet-kicker">
            {lane && !lane.synthetic && <span className="line-badge">{lane.id.slice(0, 6)}</span>}
            {m.kinds[node.kind]}
            {lane && !lane.synthetic ? ` · ${lane.name}` : ''}
          </p>
          <h2 className="sheet-title">{node.title}</h2>
        </div>
        <IconButton icon="close" label={m.sheet.close} onClick={closeSheet} />
      </div>
      <div className="sheet-body scroll-area">
        <p className={`sheet-status ${ne.status === 'failed' ? 'text-error' : ''}`}>
          <Icon name={statusIcon(node.kind, ne)} />
          <span>
            <strong>{m.status[ne.status]}</strong> · {statusLine(plan, node, ne, ev)}
          </span>
        </p>
        {dates.length > 0 && (
          <dl className="share-dates">
            {dates.map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        )}
        {node.description && <Markdown text={node.description} className="sheet-description" />}
        {node.checklist && node.checklist.length > 0 && (
          <div className="checklist-box">
            <p className="field-label">
              {m.checklist.title} {ne.checklist ? m.checklist.count(ne.checklist) : ''}
            </p>
            {items(node.checklist)}
          </div>
        )}
      </div>
    </section>
  );
  if (!compact) return <div className="share-side">{body}</div>;
  return (
    <div className="sheet-layer" role="presentation">
      <div className="sheet-backdrop" onClick={closeSheet} aria-hidden="true" />
      {body}
    </div>
  );
}
