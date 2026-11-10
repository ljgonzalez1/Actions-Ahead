import { landingMessages } from '@plan/i18n';
import { useState } from 'react';
import { useI18n } from '../../i18n/index.ts';
import { Icon } from '../ui/Icon.tsx';

const images = import.meta.glob<string>('../../assets/landing/*.jpg', { eager: true, query: '?url', import: 'default' });
const views = [
  { key: 'diagram', icon: 'route' },
  { key: 'board', icon: 'board' },
  { key: 'calendar', icon: 'calendarMonth' },
] as const;

function DemoImage({ view, icon }: { view: typeof views[number]['key']; icon: typeof views[number]['icon'] }) {
  const { locale } = useI18n();
  const text = landingMessages(locale);
  const [failed, setFailed] = useState(false);
  const src = images[`../../assets/landing/${view}.jpg`];
  return src && !failed
    ? <img className="login-tour-image" src={src} alt={text.views[view].alt} loading="lazy" decoding="async" width={1280} height={800} onError={() => setFailed(true)} />
    : <div className="login-tour-image login-tour-placeholder"><Icon name={icon} size="2.25rem" /><span>{text.demo}</span></div>;
}

export function LandingTour() {
  const { m, locale } = useI18n();
  const text = landingMessages(locale);
  return (
    <section id="login-tour" className="login-tour" aria-labelledby="login-tour-title">
      <header className="login-tour-intro">
        <h2 id="login-tour-title">{text.heading}</h2>
        <p>{text.intro}</p>
      </header>
      {views.map(({ key, icon }) => (
        <section key={key} className="login-tour-view" aria-labelledby={`login-tour-${key}`}>
          <div className="login-tour-copy">
            <Icon name={icon} size="2rem" />
            <h3 id={`login-tour-${key}`}>{m.nav[key]}</h3>
            <p>{text.views[key].body}</p>
          </div>
          <DemoImage view={key} icon={icon} />
        </section>
      ))}
    </section>
  );
}
