import { MOTION } from '@plan/config';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { installAppCommands, useKeyMapShown } from '../../app/commands.ts';
import { useEvaluation, usePlan } from '../../app/plan.ts';
import { useStore } from '../../app/store.ts';
import { closeSection, closeSheet, openDialog } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { laneStyleSheet } from '../../lib/colors.ts';
import { BoardView } from '../board/BoardView.tsx';
import { KanbanBoard } from '../board/KanbanView.tsx';
import { Diagram } from '../diagram/Diagram.tsx';
import type { Insets } from '../diagram/usePanZoom.ts';
import { NodeSheet } from '../sheet/NodeSheet.tsx';
import { Icon } from '../ui/Icon.tsx';
import { Busy, Lottie } from '../ui/Lottie.tsx';
import { BottomNav } from './BottomNav.tsx';
import { Sidebar } from './Sidebar.tsx';
import { TopBar } from './TopBar.tsx';
import { useCompact } from './useCompact.ts';
import { ErrorBoundary } from '../ui/ErrorBoundary.tsx';
import { KeyMapOverlay } from '../ui/KeyMapOverlay.tsx';
import { useLeave } from '../ui/useLeave.ts';
import { registerKanbanCommand } from '../board/commands.ts';
import { registerForcedTransitionHandler } from '../board/kanbanMoves.ts';
import { requestForcedTransition } from '../sheet/stepCommandRunner.ts';
import { installGroupExpander } from '../diagram/groupFolds.ts';
import { registerSearchCommand, useSearchOpen } from '../search/searchState.ts';
import { TabChooser } from './TabChooser.tsx';
import '../../styles/views.css';
import { StepCommandHost } from '../sheet/StepCommandHost.tsx';
import Practice from '../tutorial/Practice.tsx';

const EditorHost = lazy(() => import('../editor/EditorHost.tsx'));
const SearchDialog = lazy(() => import('../search/SearchDialog.tsx').then((x) => ({ default: x.SearchDialog })));
const AgendaView = lazy(() => import('../agenda/AgendaView.tsx'));

/** Empty plan: the first steps (create a line, upload a file, or ask an assistant) */
function EmptyBoard() {
  const { m } = useI18n();
  return (
    <div className="empty-board">
      <div className="empty-card pop-in">
        <Lottie name="empty" size={7} loop label={m.diagram.empty} />
        <h2>{m.diagram.empty}</h2>
        <p>{m.diagram.emptyHint}</p>
        <div className="chip-row">
          <button type="button" className="btn btn-filled" onClick={() => openDialog({ kind: 'wizard', mode: 'line', line: null })}>
            <Icon name="wand" />
            {m.diagram.createLine}
          </button>
          {/* An empty plan has nothing to lose: a new plan is loaded without the confirmations of a replacement */}
          <button type="button" className="btn btn-tonal" onClick={() => openDialog({ kind: 'yamlImport', route: 'replace' })}>
            <Icon name="uploadFile" />
            {m.diagram.uploadFile}
          </button>
          {/* The same single AI flow as the robot button of the side bar, opened on «create» */}
          <button type="button" className="btn btn-text" onClick={() => openDialog({ kind: 'ai', start: 'replace' })}>
            <Icon name="smartToy" />
            {m.areas.flows.ai.rail}
          </button>
        </div>
      </div>
    </div>
  );
}

/** A tab without lines yet: its lines are chosen from every line of the plan */
function EmptyTab({ tabUid, name }: { tabUid: string; name: string }) {
  const { m } = useI18n();
  return (
    <div className="empty-board empty-tab">
      <div className="empty-card pop-in">
        <Icon name="folderOpen" size="2.5rem" />
        <h2>{m.tabs.emptyTitle({ name })}</h2>
        <p>{m.tabs.emptyHint}</p>
        <button type="button" className="btn btn-filled" onClick={() => openDialog({ kind: 'tabLines', tabUid })}>
          <Icon name="addLink" />
          {m.tabs.addLines}
        </button>
      </div>
    </div>
  );
}

/**
 * Height of a floating bar, kept up to date: the diagram leaves it room (insets) and the other
 * views read it as a CSS variable (--top-h, --bottom-h).
 */
function useHeight(cssVar: string): [React.RefCallback<HTMLElement>, React.RefObject<number>] {
  const h = useRef(0);
  const ro = useRef<ResizeObserver | null>(null);
  const cb = useCallback(
    (el: HTMLElement | null) => {
      ro.current?.disconnect();
      const root = document.documentElement.style;
      if (!el) {
        h.current = 0;
        root.removeProperty(cssVar);
        return;
      }
      ro.current = new ResizeObserver(([e]) => {
        if (!e) return;
        h.current = e.borderBoxSize?.[0]?.blockSize ?? e.contentRect.height;
        root.setProperty(cssVar, `${Math.round(h.current)}px`);
      });
      ro.current.observe(el);
    },
    [cssVar],
  );
  return [cb, h];
}

/** The plan of a person: side bar (left), top bar with tabs, the view, sheets and editors */
export function UserApp() {
  const { m } = useI18n();
  const compact = useCompact();
  const plan = usePlan();
  const ev = useEvaluation();
  const view = useStore((s) => s.device.view);
  const section = useStore((s) => s.section);
  const sheetOpen = useStore((s) => s.sheetOpen && !!s.selected);
  const tabUid = useStore((s) => s.prefs.tab);
  const tabs = useStore((s) => s.tabs);
  const lineTabs = useStore((s) => s.lineTabs);
  const editor = useStore((s) => s.editor);
  const [drawer, setDrawer] = useState(false);
  // The drawer slides back out before it goes (REQ_ANIMATE_MENUS); the section closes once it is gone
  const drawerLeave = useLeave(() => {
    setDrawer(false);
    closeSection();
  }, MOTION.drawerExitMs);
  const css = useMemo(() => (plan ? laneStyleSheet(plan.lanes) : ''), [plan]);
  const [topRef, topH] = useHeight('--top-h');
  const [bottomRef, bottomH] = useHeight('--bottom-h');

  const insets = useCallback((): Insets => ({ top: topH.current ?? 0, right: 0, bottom: compact ? (bottomH.current ?? 0) : 0, left: 0 }), [compact, topH, bottomH]);

  // The keyboard commands (REQ_SHORTCUTS_*): Escape closes the innermost panel (the selection of
  // several steps, the sheet of a step, then the open section); the key map while Ctrl is held
  useEffect(() => installAppCommands(), []);
  // Views: the automatic Kanban (Alt+2) and the search (Ctrl+Shift+F) in the same registry; the
  // navigation by uid opens the collapsed boxes (groups) of a step
  useEffect(() => {
    // The board's drops that need a forced state use the editor's confirmation (same dialog as the step's menu)
    const offs = [registerKanbanCommand(), registerSearchCommand(), installGroupExpander(), registerForcedTransitionHandler((req) => requestForcedTransition(req))];
    return () => offs.forEach((off) => off());
  }, []);
  const searching = useSearchOpen();
  const keyMap = useKeyMapShown();

  // On phones a section opens the drawer, and the sheet of a step (chosen in a list) takes its place
  useEffect(() => {
    if (compact && section) setDrawer(true);
  }, [compact, section]);
  useEffect(() => {
    if (compact && sheetOpen) setDrawer(false);
  }, [compact, sheetOpen]);
  // The tutorial points at the bars of the screen: the drawer gets out of the way
  const touring = useStore((s) => s.dialog?.kind === 'tutorial');
  useEffect(() => {
    if (compact && touring) setDrawer(false);
  }, [compact, touring]);

  if (!plan || !ev)
    return (
      <div className="center-screen">
        <Busy className="busy-lg" label={m.common.loading} />
      </div>
    );
  const empty = plan.lanes.filter((l) => !l.synthetic).length === 0;
  const openTabInfo = tabUid ? tabs.find((t) => t.uid === tabUid) : undefined;
  const tabEmpty = !empty && !!openTabInfo && !Object.values(lineTabs).some((list) => list.includes(openTabInfo.uid));
  const closeDrawer = drawerLeave.leave;

  return (
    <div className={`app-shell ${compact ? 'is-compact' : 'is-wide'}`}>
      <style>{css}</style>
      <a href="#main" className="skip-link">
        {m.nav.skipToContent}
      </a>
      {!compact && (
        <ErrorBoundary scope="area">
          <Sidebar plan={plan} ev={ev} compact={false} />
        </ErrorBoundary>
      )}
      <div className="workspace">
        <div ref={topRef} className="topbar-holder">
          <TopBar compact={compact} onMenu={() => setDrawer(true)} menuOpen={drawer && !drawerLeave.closing} />
        </div>
        <main id="main" className="app-main" tabIndex={-1}>
          <h1 className="sr-only">{plan.title}</h1>
          <ErrorBoundary scope="area" resetKey={view}>
            {view === 'calendar' ? (
              <Suspense fallback={<Busy className="busy-lg" />}>
                <AgendaView plan={plan} ev={ev} compact={compact} />
              </Suspense>
            ) : view === 'kanban' ? (
              <KanbanBoard plan={plan} ev={ev} compact={compact} />
            ) : view === 'board' ? (
              <BoardView plan={plan} ev={ev} compact={compact} />
            ) : (
              <Diagram key={plan.uid} plan={plan} ev={ev} insets={insets} compact={compact} />
            )}
          </ErrorBoundary>
          {empty && view !== 'calendar' && <EmptyBoard />}
          {tabEmpty && openTabInfo && view !== 'calendar' && <EmptyTab tabUid={openTabInfo.uid} name={openTabInfo.name} />}
        </main>
        {compact && (
          <div ref={bottomRef} className="bnav-holder">
            <BottomNav />
          </div>
        )}
      </div>
      {compact && drawer && (
        <div className={`drawer-layer ${drawerLeave.closing ? 'is-closing' : ''}`} role="presentation">
          <div className="drawer-backdrop" onClick={closeDrawer} aria-hidden="true" />
          <Sidebar plan={plan} ev={ev} compact onClose={closeDrawer} />
        </div>
      )}
      {compact && sheetOpen && (
        <ErrorBoundary scope="window" onClose={closeSheet}>
          <NodeSheet plan={plan} ev={ev} />
        </ErrorBoundary>
      )}
      {/* REQ_TABS_START: after a new sign-in, which tab to open (not a tab itself) */}
      <TabChooser plan={plan} />
      {searching && (
        <Suspense fallback={null}>
          <SearchDialog />
        </Suspense>
      )}
      {/* Desktop only: never mounted in the phone presentation, even with an external keyboard */}
      {keyMap && !compact && <KeyMapOverlay />}
      {/* Editor area: the state commands of every step (menu items) and their confirmation dialog */}
      <ErrorBoundary scope="window" onClose={() => undefined}>
        <StepCommandHost />
      </ErrorBoundary>
      {/* The optional guided practice, while it runs */}
      <ErrorBoundary scope="window" onClose={() => undefined}>
        <Practice />
      </ErrorBoundary>
      {editor && (
        <Suspense
          fallback={
            <div className="modal-layer" role="status">
              <div className="modal-backdrop" />
              <Busy className="busy-lg" label={m.common.loading} />
            </div>
          }
        >
          <EditorHost />
        </Suspense>
      )}
    </div>
  );
}
