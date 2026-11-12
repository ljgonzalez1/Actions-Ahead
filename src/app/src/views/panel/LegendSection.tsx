import { EVENT_CATEGORIES } from '@plan/config';
import type { CompiledPlan } from '@plan/core';
import type { ReactNode } from 'react';
import { useI18n } from '../../i18n/index.ts';
import { CATEGORY_ICON, categoryClass } from '../../lib/categories.ts';
import { cssVars, laneVar } from '../../lib/colors.ts';
import { Icon } from '../ui/Icon.tsx';

function Swatch({ children, label }: { children: ReactNode; label: string }) {
  return (
    <li className="legend-row">
      <svg viewBox="0 0 64 28" className="legend-swatch" aria-hidden="true">
        {children}
      </svg>
      <span>{label}</span>
    </li>
  );
}

/** «Legend» tab: what every shape, colour and mark of the diagram means, and the keyboard */
export function LegendSection({ plan }: { plan: CompiledPlan }) {
  const { m } = useI18n();
  const L = m.panels.legendItems;
  const lanes = plan.lanes.filter((l) => !l.synthetic);
  return (
    <div className="stack pb-6 legend">
      {lanes.length > 0 && (
        <section>
          <h3 className="section-label">{m.nav.diagram}</h3>
          <ul className="stack-xs">
            {lanes.map((l) => (
              <li key={l.uid} className="legend-lane" style={cssVars({ lc: laneVar(l.id) })}>
                <span className="line-badge">{l.id.slice(0, 6)}</span>
                <span>{l.name}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {/* The eight categories of core's classification: the same names, icons and colours (tokens --cat-*) in every view */}
      <section>
        <h3 className="section-label">{m.areas.views.legend.categories}</h3>
        <ul className="legend-categories">
          {EVENT_CATEGORIES.map((c) => (
            <li key={c} className={`legend-row legend-category ${categoryClass(c)}`}>
              <span className="cat-chip">
                <Icon name={CATEGORY_ICON[c]} />
                {m.areas.core.categories[c]}
              </span>
              <span className="muted small">{m.areas.views.categoryHints[c]}</span>
            </li>
          ))}
        </ul>
        <p className="field-hint">{m.areas.views.legend.categoriesNote}</p>
      </section>
      <section>
        <h3 className="section-label">{m.nav.steps}</h3>
        <ul>
          <Swatch label={L.available}>
            <rect x="6" y="4" width="52" height="20" rx="6" className="lg-card lg-available" />
          </Swatch>
          <Swatch label={L.done}>
            <rect x="6" y="4" width="52" height="20" rx="6" className="lg-card lg-done" />
          </Swatch>
          <Swatch label={L.task}>
            <rect x="6" y="4" width="52" height="20" rx="6" className="lg-card" />
          </Swatch>
          <Swatch label={L.wait}>
            <rect x="6" y="4" width="52" height="20" rx="6" className="lg-card lg-wait" />
          </Swatch>
          <Swatch label={L.decision}>
            <path d="M12 4 H52 L58 10 V18 L52 24 H12 L6 18 V10 Z" className="lg-card lg-decision" />
          </Swatch>
          <Swatch label={L.milestone}>
            <rect x="6" y="4" width="52" height="20" rx="10" className="lg-card" />
          </Swatch>
          <Swatch label={L.doc}>
            <path d="M12 4 H50 L58 12 V20 Q58 24 54 24 H10 Q6 24 6 20 V8 Q6 4 10 4 Z" className="lg-card" />
          </Swatch>
          <Swatch label={L.note}>
            <rect x="6" y="6" width="52" height="16" rx="4" className="lg-card lg-note" />
          </Swatch>
          <Swatch label={L.junction}>
            <rect x="18" y="8" width="28" height="12" rx="6" className="lg-junction" />
          </Swatch>
          <Swatch label={L.failed}>
            <rect x="6" y="4" width="52" height="20" rx="6" className="lg-card lg-failed" />
          </Swatch>
          <Swatch label={L.cancelled}>
            <rect x="6" y="4" width="52" height="20" rx="6" className="lg-card lg-cancelled" />
          </Swatch>
          <Swatch label={L.upcoming}>
            <rect x="6" y="4" width="52" height="20" rx="6" className="lg-card lg-upcoming" />
          </Swatch>
          <Swatch label={L.collapsed}>
            <circle cx="32" cy="14" r="7" className="lg-card lg-available" />
          </Swatch>
        </ul>
      </section>
      <section>
        <h3 className="section-label">{m.editor.sections.connections}</h3>
        <ul>
          <Swatch label={L.strong}>
            <path d="M4 14 H60" className="lg-track" />
          </Swatch>
          <Swatch label={L.pending}>
            <path d="M4 14 H60" className="lg-track lg-pending" />
          </Swatch>
          <Swatch label={L.soft}>
            <path d="M4 14 H60" className="lg-track lg-soft" />
          </Swatch>
          <Swatch label={L.loop}>
            <path d="M8 22 H40 Q56 22 56 14 Q56 6 40 6 H8" className="lg-track lg-loop" fill="none" />
          </Swatch>
          <Swatch label={L.join}>
            <path d="M4 4 L32 14 M4 24 L32 14 M32 14 H60" className="lg-track" />
            <circle cx="32" cy="14" r="6" className="lg-join" />
            <circle cx="32" cy="14" r="2.3" className="lg-join-dot" />
          </Swatch>
          <Swatch label={L.crossing}>
            <path d="M32 2 V26" className="lg-track lg-other" />
            <path d="M4 14 H60" className="lg-casing" />
            <path d="M4 14 H60" className="lg-track" />
          </Swatch>
          <Swatch label={L.roadblock}>
            <path d="M4 14 H60" className="lg-mark lg-roadblock" />
            <path d="M4 14 H60" className="lg-track" />
          </Swatch>
          <Swatch label={L.impossible}>
            <path d="M4 14 H60" className="lg-mark lg-impossible" />
            <path d="M4 14 H60" className="lg-track" />
          </Swatch>
          <Swatch label={L.risk}>
            <path d="M4 14 H60" className="lg-mark lg-risk" />
            <path d="M4 14 H60" className="lg-track" />
          </Swatch>
          <Swatch label={L.archivedStub}>
            <path d="M32 4 V24" className="lg-track lg-stub" />
            <circle cx="32" cy="5" r="4" className="lg-stub-cap" />
          </Swatch>
        </ul>
      </section>
      <p className="card small">{m.panels.legendNote}</p>
      <section>
        <h3 className="section-label">{m.panels.keysTitle}</h3>
        <dl className="keys">
          {m.diagram.keys.map(([k, v]) => (
            <div key={k}>
              <dt>
                <kbd>{k}</kbd>
              </dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}
