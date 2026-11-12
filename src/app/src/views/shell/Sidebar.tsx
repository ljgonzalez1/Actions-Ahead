import type { CompiledPlan, Evaluation } from '@plan/core';
import { DEVICE_VIEWS } from '@plan/core/offline';
import { lazy, Suspense, useLayoutEffect, useRef, useState } from 'react';
import { inOpenTab, useOutsideTab } from '../../app/plan.ts';
import { useStore } from '../../app/store.ts';
import type { Section, View } from '../../app/types.ts';
import { closeSection, openDialog, rememberScroll, scrollOf, setView, toggleSection } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import type { IconName } from '../../lib/icons.ts';
import { ArchiveSection } from '../panel/ArchiveSection.tsx';
import { DatesSection } from '../panel/DatesSection.tsx';
import { FilesSection } from '../panel/FilesSection.tsx';
import { LegendSection } from '../panel/LegendSection.tsx';
import { StepsSection } from '../panel/StepsSection.tsx';
import { NodeSheet } from '../sheet/NodeSheet.tsx';
import { Icon } from '../ui/Icon.tsx';
import { IconButton } from '../ui/IconButton.tsx';
import { Busy } from '../ui/Lottie.tsx';
import { Menu } from '../ui/Menu.tsx';
import { ScrollRow } from '../ui/ScrollRow.tsx';
import { Logo } from './Logo.tsx';
import { accountItems } from './menus.ts';

const SettingsSection = lazy(() => import('../panel/SettingsSection.tsx'));
const NotesSection = lazy(() => import('../panel/NotesSection.tsx'));

export const SECTION_ICONS: Record<Section, IconName> = { next: 'checklist', dates: 'calendar', legend: 'info', archive: 'archive', files: 'attachFile', notes: 'note', settings: 'settings' };
export const VIEW_ICONS: Record<View, IconName> = { diagram: 'route', kanban: 'kanban', board: 'board', calendar: 'calendarMonth' };

export function sectionLabel(m: ReturnType<typeof useI18n>['m'], s: Section): string {
  return { next: m.nav.steps, dates: m.nav.dates, legend: m.nav.legend, archive: m.nav.archive, files: m.nav.files, notes: m.nav.notes, settings: m.nav.settings }[s];
}

export function SectionContent({ section, plan, ev }: { section: Section; plan: CompiledPlan; ev: Evaluation }) {
  switch (section) {
    case 'next':
      return <StepsSection plan={plan} ev={ev} />;
    case 'dates':
      return <DatesSection plan={plan} ev={ev} />;
    case 'legend':
      return <LegendSection plan={plan} />;
    case 'archive':
      return <ArchiveSection plan={plan} ev={ev} />;
    case 'files':
      return <FilesSection plan={plan} />;
    case 'notes':
      return (
        <Suspense fallback={<Busy className="busy-lg" />}>
          <NotesSection />
        </Suspense>
      );
    case 'settings':
      return (
        <Suspense fallback={<Busy className="busy-lg" />}>
          <SettingsSection />
        </Suspense>
      );
  }
}

/**
 * The scrolling body of a section: it opens where it was left (going back from the sheet of a step,
 * or after checking one, the list is where it was: APP_SCROLL)
 */
function PanelBody({ section, children }: { section: Section; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.scrollTop = scrollOf(section);
    // Lists drawn a moment later (lazy sections) are placed again once
    const raf = requestAnimationFrame(() => {
      if (el.scrollTop === 0 && scrollOf(section) > 0) el.scrollTop = scrollOf(section);
    });
    return () => cancelAnimationFrame(raf);
  }, [section]);
  return (
    <div ref={ref} className="side-panel-body scroll-area" onScroll={(e) => rememberScroll(section, e.currentTarget.scrollTop)}>
      {children}
    </div>
  );
}

/**
 * The side bar, on the left: a rail with the views and the sections (always visible on large
 * screens), and the panel of the open section — or the sheet of the selected step. On phones the
 * same bar opens as a drawer from the left.
 */
export function Sidebar({ plan, ev, compact, onClose }: { plan: CompiledPlan; ev: Evaluation; compact: boolean; onClose?: () => void }) {
  const { m } = useI18n();
  const section = useStore((s) => s.section);
  const view = useStore((s) => s.device.view);
  const sheetOpen = useStore((s) => s.sheetOpen && !!s.selected);
  const [account, setAccount] = useState<HTMLElement | null>(null);
  const outside = useOutsideTab();
  const archived = plan.lanes.filter((l) => !l.synthetic && l.archived).length;
  // What the open tab has to do (every line in the main tab)
  const available = outside ? ev.available.filter((id) => inOpenTab(plan.nodes[id], outside)).length : ev.available.length;
  // v0.8.3: the Kanban and the board by line are two views of their own (DEVICE_VIEWS keeps this order)
  const views: readonly View[] = DEVICE_VIEWS;
  const sections: Section[] = ['next', 'dates', 'legend', 'archive', 'files', 'notes'];
  const panel = !compact && sheetOpen ? 'sheet' : section;

  const railButton = (key: string, icon: IconName, label: string, active: boolean, onClick: () => void, badge?: number) => (
    <li key={key}>
      <button type="button" className={`rail-btn ${active ? 'rail-btn-active' : ''}`} aria-pressed={active} onClick={onClick} title={label} data-section={key}>
        <span className="rail-pill">
          <Icon name={icon} />
          {badge ? <span className="badge-count badge-small">{badge > 99 ? '99+' : badge}</span> : null}
        </span>
        <span className="rail-label">{label}</span>
      </button>
    </li>
  );

  return (
    <div className={`sidebar ${panel ? 'sidebar-with-panel' : ''} ${compact ? 'sidebar-drawer' : ''}`}>
      <ScrollRow axis="y" as="nav" outerClassName="rail-row" className="rail" aria-label={m.nav.menu}>
        <div className="rail-top">
          <Logo className="rail-logo" />
          {compact && <IconButton icon="close" label={m.nav.closeMenu} onClick={onClose} />}
        </div>
        <ul className="rail-group" aria-label={m.nav.views}>
          {views.map((v) =>
            railButton(v, VIEW_ICONS[v], m.nav[v], view === v && !panel, () => {
              setView(v);
              if (compact) onClose?.();
              else closeSection();
            }),
          )}
        </ul>
        <ul className="rail-group" aria-label={m.nav.panel}>
          {sections.map((s) => railButton(s, SECTION_ICONS[s], sectionLabel(m, s), panel === s, () => toggleSection(s), s === 'archive' ? archived : s === 'next' ? available : undefined))}
        </ul>
        <ul className="rail-group rail-bottom">
          {/* v0.8.3: the single AI flow (edit or replace the plan with an assistant) */}
          <li>
            <button
              type="button"
              className="rail-btn rail-ai"
              aria-haspopup="dialog"
              onClick={() => {
                if (compact) onClose?.();
                openDialog({ kind: 'ai' });
              }}
              title={m.areas.flows.ai.railHint}
              data-section="ai"
            >
              <span className="rail-pill">
                <Icon name="smartToy" />
              </span>
              <span className="rail-label">{m.areas.flows.ai.rail}</span>
            </button>
          </li>
          {railButton('settings', 'settings', m.nav.settings, panel === 'settings', () => toggleSection('settings'))}
          <li>
            <button type="button" className="rail-btn" aria-haspopup="menu" onClick={(e) => setAccount(e.currentTarget)} title={m.session.account}>
              <span className="rail-pill">
                <Icon name="person" />
              </span>
              <span className="rail-label">{m.session.account}</span>
            </button>
          </li>
        </ul>
      </ScrollRow>
      {panel && (
        <aside className="side-panel" aria-label={panel === 'sheet' ? m.sheet.title : sectionLabel(m, panel)}>
          {panel === 'sheet' ? (
            <NodeSheet plan={plan} ev={ev} docked />
          ) : (
            <>
              <div className="side-panel-head">
                <Icon name={SECTION_ICONS[panel]} />
                <h2>{sectionLabel(m, panel)}</h2>
                <IconButton icon="close" label={m.common.close} onClick={closeSection} />
              </div>
              <PanelBody section={panel}>
                <SectionContent section={panel} plan={plan} ev={ev} />
              </PanelBody>
            </>
          )}
        </aside>
      )}
      {account && <Menu anchor={account} label={m.session.account} items={accountItems()} onClose={() => setAccount(null)} />}
    </div>
  );
}
