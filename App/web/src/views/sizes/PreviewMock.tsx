import type { InterfaceKind } from '@plan/config';
import { useI18n } from '../../i18n/index.ts';
import { cssVars } from '../../lib/colors.ts';
import type { IconName } from '../../lib/icons.ts';
import { Logo } from '../shell/Logo.tsx';
import { SECTION_ICONS, VIEW_ICONS } from '../shell/Sidebar.tsx';
import { Icon } from '../ui/Icon.tsx';

/**
 * What the previews of the sizes show (APP_PREVIAS_PANTALLA): the shell of the app — top bar with
 * tabs, the board, the bottom bar of phones or the side bar of computers — with an example plan.
 * It uses the same markup and classes as the real views, so the page's own CSS gives it exactly the
 * sizes chosen. Nothing in it is interactive (the preview is inert).
 */

/** Colours of the example lines (as the plan gives them: OKLCH hue and chroma) */
const LINES = [
  { code: 'CASA', hue: 245, chroma: 0.15, priority: 'high' as const, done: 1, total: 4 },
  { code: 'TRAM', hue: 160, chroma: 0.12, priority: 'normal' as const, done: 0, total: 3 },
  { code: 'FAM', hue: 330, chroma: 0.14, priority: 'normal' as const, done: 2, total: 5 },
];
const TAB_COLORS = ['amber', 'pink', 'teal'] as const;
const TAB_ICONS: IconName[] = ['house', 'people-group', 'file-contract'];
/** Status of the example steps of each column: done, available or waiting */
const COLUMNS: ReadonlyArray<ReadonlyArray<{ step: number; state: 'done' | 'available' | 'locked'; timers?: boolean }>> = [
  [
    { step: 0, state: 'done' },
    { step: 1, state: 'available' },
    { step: 2, state: 'locked', timers: true },
    { step: 3, state: 'locked' },
  ],
  [
    { step: 4, state: 'available' },
    { step: 5, state: 'locked' },
  ],
  [
    { step: 6, state: 'done' },
    { step: 7, state: 'available' },
  ],
];

const lineVar = (i: number): string => `var(--line-sample${i})`;

export function PreviewMock({ kind }: { kind: InterfaceKind }) {
  const { m } = useI18n();
  const x = m.sizes.sample;
  const phone = kind === 'phone';
  const colours = cssVars(Object.fromEntries(LINES.map((l, i) => [`line-sample${i}`, `oklch(var(--line-l) calc(${l.chroma} * var(--line-c-mul)) ${l.hue})`])));
  const statusText = { done: m.status.done, available: m.status.available, locked: m.status.locked };

  const tabs = (
    <div className={`scroll-row scroll-row-x tabbar-row ${phone ? 'has-after' : ''}`}>
      <div className="scroll-row-inner tabbar" role="presentation">
        <button type="button" tabIndex={-1} className="tab-chip tab-main" aria-selected="false">
          <Icon name="layers" />
          <span>{m.tabs.main}</span>
        </button>
        {x.tabs.map((name, i) => (
          <button key={name} type="button" tabIndex={-1} className="tab-chip" data-color={TAB_COLORS[i]} aria-selected={i === 0}>
            <Icon name={TAB_ICONS[i] ?? 'folder'} />
            <span>{name}</span>
            <span className="tab-count">{i + 1}</span>
          </button>
        ))}
      </div>
    </div>
  );

  const columns = (
    <div className={phone ? 'board board-compact' : 'board'}>
      <div className="board-toolbar">
        <div className="seg" role="presentation">
          <button type="button" tabIndex={-1} aria-checked="true" role="radio">
            <Icon name="checklist" />
            <span>{m.board.todo}</span>
          </button>
          <button type="button" tabIndex={-1} aria-checked="false" role="radio">
            <Icon name="list" />
            <span>{m.common.all}</span>
          </button>
          <button type="button" tabIndex={-1} aria-checked="false" role="radio">
            <Icon name="checkCircle" />
            <span>{m.status.done}</span>
          </button>
        </div>
      </div>
      <div className="board-columns scroll-area">
        {LINES.map((l, i) => (
          <section key={l.code} className={`board-col prio-${l.priority}`} style={cssVars({ lc: lineVar(i) })}>
            <header className="board-col-head">
              <span className="line-badge">{l.code}</span>
              <div className="min-w-0 flex-1">
                <h2 className="board-col-title">{x.lines[i]}</h2>
                <p className="muted small">
                  {m.priority.names[l.priority]} · {l.done}/{l.total}
                </p>
              </div>
              <div className="board-ring">
                <svg viewBox="0 0 36 36" aria-hidden="true">
                  <circle cx="18" cy="18" r="15.5" className="ring-bg" />
                  <circle cx="18" cy="18" r="15.5" className="ring-fg" pathLength={100} strokeDasharray={`${Math.round((l.done / l.total) * 100)} 100`} />
                </svg>
              </div>
              <button type="button" tabIndex={-1} className="icon-btn">
                <Icon name="expandLess" />
              </button>
            </header>
            <ul className="board-steps">
              {(COLUMNS[i] ?? []).map((s) => (
                <li key={s.step} className={`board-step st-${s.state}`}>
                  <button type="button" tabIndex={-1} className="board-check" aria-pressed={s.state === 'done'}>
                    <Icon name={s.state === 'done' ? 'checkCircle' : s.state === 'locked' ? 'lock' : 'radio'} />
                  </button>
                  <button type="button" tabIndex={-1} className="board-step-main">
                    <span className="board-step-title">{x.steps[s.step]}</span>
                    <span className="board-step-meta">
                      <span>{statusText[s.state]}</span>
                    </span>
                    {s.timers && (
                      <div className="timers timers-compact">
                        <div className="timer timer-start">
                          <Icon name="hourglass" />
                          <span className="timer-value">12:04:30</span>
                        </div>
                      </div>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );

  const conn = (
    <button type="button" tabIndex={-1} className="icon-btn conn conn-live">
      <svg viewBox="0 0 24 24" className="conn-icon" aria-hidden="true">
        <circle className="conn-ring" cx="12" cy="12" r="9" />
        <circle className="conn-dot" cx="12" cy="12" r="4" />
      </svg>
    </button>
  );

  if (phone)
    return (
      <div className="app-shell is-compact" style={colours}>
        <div className="workspace">
          <div className="topbar-holder">
            <header className="topbar-wrap">
              <div className="topbar glass-strong">
                <button type="button" tabIndex={-1} className="icon-btn">
                  <Icon name="menu" />
                </button>
                <button type="button" tabIndex={-1} className="topbar-title">
                  <span className="topbar-name">{x.title}</span>
                  <span className="topbar-sub">{x.subtitle}</span>
                </button>
                <div className="topbar-actions">
                  <button type="button" tabIndex={-1} className="icon-btn">
                    <Icon name="refresh" />
                  </button>
                  {conn}
                </div>
              </div>
              {tabs}
            </header>
          </div>
          <main className="app-main">{columns}</main>
          <div className="bnav-holder">
            <nav className="bnav glass-strong">
              <ul>
                {(
                  [
                    [VIEW_ICONS.diagram, m.nav.diagram, false],
                    [VIEW_ICONS.board, m.nav.board, true],
                  ] as const
                ).map(([icon, label, on]) => (
                  <li key={label}>
                    <button type="button" tabIndex={-1} className="bnav-item" aria-current={on ? 'page' : undefined}>
                      <span className="bnav-pill">
                        <Icon name={icon} />
                      </span>
                      <span className="bnav-label">{label}</span>
                    </button>
                  </li>
                ))}
                <li>
                  <button type="button" tabIndex={-1} className="bnav-fab">
                    <Icon name="add" />
                  </button>
                </li>
                {(
                  [
                    [VIEW_ICONS.calendar, m.nav.calendar],
                    [SECTION_ICONS.next, m.nav.steps],
                  ] as const
                ).map(([icon, label]) => (
                  <li key={label}>
                    <button type="button" tabIndex={-1} className="bnav-item">
                      <span className="bnav-pill">
                        <Icon name={icon} />
                      </span>
                      <span className="bnav-label">{label}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </nav>
          </div>
        </div>
      </div>
    );

  const rail = (icon: IconName, label: string, active = false, badge?: number) => (
    <li key={label}>
      <button type="button" tabIndex={-1} className={`rail-btn ${active ? 'rail-btn-active' : ''}`} aria-pressed={active}>
        <span className="rail-pill">
          <Icon name={icon} />
          {badge ? <span className="badge-count badge-small">{badge}</span> : null}
        </span>
        <span className="rail-label">{label}</span>
      </button>
    </li>
  );
  return (
    <div className="app-shell is-wide" style={colours}>
      <div className="sidebar sidebar-with-panel">
        <div className="scroll-row scroll-row-y rail-row">
          <nav className="scroll-row-inner rail">
            <div className="rail-top">
              <Logo className="rail-logo" />
            </div>
            <ul className="rail-group">
              {rail(VIEW_ICONS.diagram, m.nav.diagram)}
              {rail(VIEW_ICONS.board, m.nav.board)}
              {rail(VIEW_ICONS.calendar, m.nav.calendar)}
            </ul>
            <ul className="rail-group">
              {rail(SECTION_ICONS.next, m.nav.steps, true, 3)}
              {rail(SECTION_ICONS.dates, m.nav.dates)}
              {rail(SECTION_ICONS.legend, m.nav.legend)}
              {rail(SECTION_ICONS.archive, m.nav.archive)}
            </ul>
            <ul className="rail-group rail-bottom">
              {rail(SECTION_ICONS.settings, m.nav.settings)}
              {rail('person', m.session.account)}
            </ul>
          </nav>
        </div>
        <aside className="side-panel">
          <div className="side-panel-head">
            <Icon name={SECTION_ICONS.next} />
            <h2>{m.nav.steps}</h2>
            <button type="button" tabIndex={-1} className="icon-btn">
              <Icon name="close" />
            </button>
          </div>
          <div className="side-panel-body scroll-area">
            <div className="stack pb-6">
              <div className="card progress-card">
                <div className="progress-ring">
                  <svg viewBox="0 0 36 36" aria-hidden="true">
                    <circle cx="18" cy="18" r="15.5" className="ring-bg" />
                    <circle cx="18" cy="18" r="15.5" className="ring-fg" strokeDasharray="25 97.4" />
                  </svg>
                  <span>25%</span>
                </div>
                <div className="min-w-0">
                  <p className="text-strong">{m.topbar.progress({ done: 3, total: 12 })}</p>
                  <p className="muted small">{m.chips.value({ label: m.panels.available, value: m.common.count({ n: 3 }) })}</p>
                </div>
              </div>
              {LINES.slice(0, 2).map((l, i) => (
                <section key={l.code} className="lane-group" style={cssVars({ lc: lineVar(i) })}>
                  <div className="lane-group-head">
                    <button type="button" tabIndex={-1} className="lane-group-toggle" aria-expanded="true">
                      <Icon name="expandMore" className="lane-group-chevron" />
                      <span className="line-badge">{l.code}</span>
                      <h3>{x.lines[i]}</h3>
                    </button>
                    <span className="lane-count">
                      {l.done}/{l.total}
                    </span>
                  </div>
                  <div>
                    <ul>
                      {(COLUMNS[i] ?? [])
                        .filter((s) => s.state === 'available')
                        .map((s) => (
                          <li key={s.step} className="step-row">
                            <button type="button" tabIndex={-1} role="checkbox" aria-checked="false" className="checkbox">
                              <span />
                            </button>
                            <button type="button" tabIndex={-1} className="step-row-main">
                              <span className="list-title">{x.steps[s.step]}</span>
                              <span className="list-sub">{m.status.available}</span>
                            </button>
                          </li>
                        ))}
                    </ul>
                  </div>
                </section>
              ))}
            </div>
          </div>
        </aside>
      </div>
      <div className="workspace">
        <div className="topbar-holder">
          <header className="topbar-wrap">
            <div className="topbar glass-strong">
              <button type="button" tabIndex={-1} className="topbar-title">
                <span className="topbar-name">{x.title}</span>
                <span className="topbar-sub">{x.subtitle}</span>
              </button>
              {tabs}
              <div className="topbar-actions">
                <button type="button" tabIndex={-1} className="btn btn-filled topbar-add">
                  <Icon name="add" />
                  <span className="topbar-add-label">{m.nav.add}</span>
                </button>
                {conn}
              </div>
            </div>
          </header>
        </div>
        <main className="app-main">{columns}</main>
      </div>
    </div>
  );
}
