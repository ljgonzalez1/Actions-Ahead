import { useState, type ReactNode } from 'react';
import { useI18n } from '../../i18n/index.ts';
import type { IconName } from '../../lib/icons.ts';
import { Icon } from '../ui/Icon.tsx';
import './landing.css';

/**
 * REQ_LANDING: the longer landing page under the sign-in, in plain language. First, screenshots of a
 * small plan in each view (diagram, Kanban, calendar, list of steps); then the map, the steps, the
 * views, the assistant, every device and privacy, with illustrations drawn here with the app's own
 * shapes and colours (accessible: each one has its description).
 *
 * The screenshots follow the theme in force (the data-theme of <html>, the device's or the one the
 * person chose) and the size of the screen: a phone gets the phone pictures, a larger screen the
 * desktop ones. They are files of public/screens/ (npm run screenshots makes them again).
 */

export const SCREEN_VIEWS = ['diagram', 'kanban', 'calendar', 'list'] as const;
export type ScreenView = (typeof SCREEN_VIEWS)[number];
/** Below this width the phone pictures are used (the same breakpoint as the compact layout of the app) */
export const SCREENS_PHONE_MAX_PX = 720;
/** The file of a screenshot: public/screens/<view>-<device>-<theme>.webp */
export const screenFile = (view: ScreenView, device: 'desktop' | 'mobile', theme: 'light' | 'dark'): string => `/screens/${view}-${device}-${theme}.webp`;

function Screens() {
  const { m } = useI18n();
  const s = m.areas.flows.landing.screens;
  const [view, setView] = useState<ScreenView>('diagram');
  return (
    <section id="landing-screens" className="landing-screens" aria-labelledby="landing-screens-title">
      <h2 id="landing-screens-title">{s.title}</h2>
      <p>{s.text}</p>
      <div className="landing-screens-tabs" role="tablist" aria-label={s.label}>
        {SCREEN_VIEWS.map((v) => (
          <button key={v} type="button" role="tab" id={`landing-screen-tab-${v}`} aria-selected={v === view} aria-controls="landing-screen-panel" className={`chip ${v === view ? 'is-selected' : ''}`} onClick={() => setView(v)}>
            {s.tabs[v]}
          </button>
        ))}
      </div>
      <figure id="landing-screen-panel" className="landing-shot" role="tabpanel" aria-labelledby={`landing-screen-tab-${view}`}>
        {(['light', 'dark'] as const).map((theme) => (
          <picture key={theme} className={`landing-shot-${theme}`}>
            <source media={`(max-width: ${SCREENS_PHONE_MAX_PX}px)`} srcSet={screenFile(view, 'mobile', theme)} />
            <img src={screenFile(view, 'desktop', theme)} alt={s.alt[view]} loading="lazy" decoding="async" draggable={false} />
          </picture>
        ))}
        <figcaption className="note">{s.captions[view]}</figcaption>
      </figure>
    </section>
  );
}

const LINES = ['#3346d3', '#0b9e74', '#ef6a1b'] as const;

/** The metro map: three lines (areas of life), their stations (steps) and one connection between lines */
function MapFigure() {
  return (
    <svg viewBox="0 0 320 180" className="landing-svg" aria-hidden="true" focusable="false">
      <rect x="0" y="0" width="320" height="180" rx="18" className="fig-bg" />
      {LINES.map((c, i) => (
        <g key={c}>
          <rect x={22 + i * 98} y="16" width="80" height="148" rx="14" fill={c} opacity="0.08" />
          <path d={`M${62 + i * 98} 34 V150`} stroke={c} strokeWidth="7" strokeLinecap="round" />
          {[48, 88, 128].map((y, k) => (
            <circle key={y} cx={62 + i * 98} cy={y} r="9" fill={k === 0 && i !== 1 ? c : 'var(--md-surface-lowest)'} stroke={c} strokeWidth="4" />
          ))}
        </g>
      ))}
      <path d="M71 88 C 110 88, 120 128, 151 128" fill="none" stroke="var(--md-on-surface-variant)" strokeWidth="2.5" strokeDasharray="5 5" />
      <path d="M169 48 C 205 48, 220 88, 249 88" fill="none" stroke="var(--md-on-surface-variant)" strokeWidth="2.5" strokeDasharray="5 5" />
    </svg>
  );
}

function StepsFigure({ labels }: { labels: readonly string[] }) {
  const tones = ['done', 'doing', 'todo', 'wait'] as const;
  return (
    <div className="landing-steps" aria-hidden="true">
      {labels.map((l, i) => (
        <div key={l} className={`landing-step landing-step-${tones[i % tones.length] ?? 'todo'}`}>
          <span className="landing-step-dot" />
          <span>{l}</span>
        </div>
      ))}
    </div>
  );
}

function ViewsFigure({ columns }: { columns: readonly string[] }) {
  return (
    <div className="landing-board" aria-hidden="true">
      {columns.map((c, i) => (
        <div key={c} className="landing-col">
          <p className="landing-col-title">{c}</p>
          {Array.from({ length: 3 - i }, (_, k) => (
            <span key={k} className="landing-card" style={{ borderInlineStartColor: LINES[(i + k) % LINES.length] }} />
          ))}
        </div>
      ))}
    </div>
  );
}

function Section({ id, icon, title, text, points, figure, figureLabel, flip = false }: { id: string; icon: IconName; title: string; text: string; points: readonly string[]; figure: ReactNode; figureLabel: string; flip?: boolean }) {
  return (
    <section id={id} className={`landing-section ${flip ? 'is-flipped' : ''}`} aria-labelledby={`${id}-title`}>
      <div className="landing-copy">
        <Icon name={icon} size="1.75rem" className="landing-icon" />
        <h2 id={`${id}-title`}>{title}</h2>
        <p>{text}</p>
        <ul className="landing-points">
          {points.map((p) => (
            <li key={p}>
              <Icon name="check" />
              <span>{p}</span>
            </li>
          ))}
        </ul>
      </div>
      <figure className="landing-figure" role="img" aria-label={figureLabel}>
        {figure}
        <figcaption className="note">{figureLabel}</figcaption>
      </figure>
    </section>
  );
}

export function LandingSections({ onSignIn, onRegister, registration }: { onSignIn: () => void; onRegister: () => void; registration: boolean }) {
  const { m } = useI18n();
  const l = m.areas.flows.landing;
  return (
    <div className="landing-sections" id="landing-more">
      <Screens />
      <Section id="landing-map" icon="route" title={l.map.title} text={l.map.text} points={l.map.points} figure={<MapFigure />} figureLabel={l.map.figure} />
      <Section id="landing-steps" icon="checklist" title={l.steps.title} text={l.steps.text} points={l.steps.points} figure={<StepsFigure labels={l.steps.examples} />} figureLabel={l.steps.figure} flip />
      <Section id="landing-views" icon="board" title={l.views.title} text={l.views.text} points={l.views.points} figure={<ViewsFigure columns={l.views.columns} />} figureLabel={l.views.figure} />
      <Section
        id="landing-ai"
        icon="smartToy"
        title={l.ai.title}
        text={l.ai.text}
        points={l.ai.points}
        figure={
          <ol className="landing-flow" aria-hidden="true">
            {l.ai.flow.map((s, i) => (
              <li key={s}>
                <span className="landing-flow-n">{i + 1}</span>
                {s}
              </li>
            ))}
          </ol>
        }
        figureLabel={l.ai.figure}
        flip
      />
      <Section
        id="landing-devices"
        icon="smartphone"
        title={l.devices.title}
        text={l.devices.text}
        points={l.devices.points}
        figure={
          <div className="landing-devices" aria-hidden="true">
            <Icon name="computer" size="4rem" />
            <Icon name="smartphone" size="3rem" />
            <Icon name="cloudOff" size="2rem" />
          </div>
        }
        figureLabel={l.devices.figure}
      />
      <Section
        id="landing-privacy"
        icon="shield"
        title={l.privacy.title}
        text={l.privacy.text}
        points={l.privacy.points}
        figure={
          <div className="landing-devices" aria-hidden="true">
            <Icon name="lock" size="3.5rem" />
            <Icon name="share" size="2.5rem" />
          </div>
        }
        figureLabel={l.privacy.figure}
        flip
      />
      <section className="landing-cta" aria-labelledby="landing-cta-title">
        <h2 id="landing-cta-title">{l.ctaTitle}</h2>
        <p>{l.ctaText}</p>
        <div className="chip-row">
          <button type="button" className="btn btn-filled" onClick={onSignIn}>
            <Icon name="login" />
            {m.login.signIn}
          </button>
          {registration && (
            <button type="button" className="btn btn-outlined" onClick={onRegister}>
              <Icon name="personAdd" />
              {m.register.button}
            </button>
          )}
        </div>
      </section>
      <footer className="landing-footer note">{l.footer}</footer>
    </div>
  );
}
