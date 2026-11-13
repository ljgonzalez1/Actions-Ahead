import { landingMessages, v8Messages } from '@plan/i18n';
import { api } from '../../app/api.ts';
import { Modal } from '../ui/Modal.tsx';
import { LOGIN_CAROUSEL, LOGIN_PASSWORD_MAX, USERNAME_POLICY } from '@plan/config';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { login } from '../../app/session.ts';
import { useStore } from '../../app/store.ts';
import { errorText } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { reducedMotion } from '../../lib/platform.ts';
import { cleanLine, cleanPassword } from '../../lib/sanitize.ts';
import { Logo } from '../shell/Logo.tsx';
import { Icon } from '../ui/Icon.tsx';
import { IconButton } from '../ui/IconButton.tsx';
import { LanguageButton } from '../ui/LanguageButton.tsx';
import { Busy } from '../ui/Lottie.tsx';
import { RegisterForm } from './RegisterForm.tsx';
import { LandingTour } from './LandingTour.tsx';

/**
 * Sign-in screen: a carousel of photos with slow zoom and cross-fades, the caption of each
 * picture, and a card whose «Sign in» button unfolds the username and password fields, and
 * whose «Request an account» button unfolds the request (the administrator approves it).
 * The carousel can be paused (and never moves with «reduce motion»).
 */

/** The username of the administrator comes from .env, so the login only cleans and limits usernames */
const LOGIN_USERNAME_MAX = USERNAME_POLICY.maxLength * 2;

function photo(name: string, kind: 'l' | 'p'): string {
  return `${LOGIN_CAROUSEL.photoDir}${name}-${kind}.webp`;
}

function PasswordReset({ token, close }: { token: string | null; close: () => void }) {
  const { m, locale } = useI18n();
  const copy = v8Messages(locale).reset;
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  return <Modal title={copy.title} icon="key" onClose={close} locked={busy}>
    {done ? <p role="status">{token ? copy.updated : copy.sent}</p> :
      <form className="stack" onSubmit={async (event) => {
        event.preventDefault();
        setBusy(true);
        setProblem(null);
        try {
          if (token) await api.confirmReset(token, value);
          else await api.requestReset(value);
          setDone(true);
        } catch (error) { setProblem(errorText(error)); }
        finally { setBusy(false); }
      }}>
        <label>{token ? m.login.password : copy.email}
          <input type={token ? 'password' : 'email'} autoComplete={token ? 'new-password' : 'email'} value={value} required maxLength={token ? LOGIN_PASSWORD_MAX : 254} onChange={(event) => setValue(event.target.value)} />
        </label>
        {problem && <p role="alert">{problem}</p>}
        <button className="btn btn-filled" disabled={busy} type="submit">{m.common.confirm}</button>
      </form>}
  </Modal>;
}

export function LoginScreen() {
  const signingOut = useStore((s) => s.signingOut);
  const allowReset = useStore((s) => s.config?.passwordReset === true);
  const [token, setToken] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get('reset'));
  const [reset, setReset] = useState(!!token);
  const closeReset = () => {
    setReset(false);
    if (token) history.replaceState(null, '', location.pathname + location.search);
    setToken(null);
  };
  const { m, locale } = useI18n();
  const slides = m.login.slides;
  const total = Math.min(slides.length, LOGIN_CAROUSEL.photos.length);
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(() => reducedMotion());
  const [open, setOpen] = useState(false);
  const [registering, setRegistering] = useState(false);
  const registration = useStore((st) => st.config?.registration ?? false);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const userRef = useRef<HTMLInputElement>(null);
  const pageRef = useRef<HTMLElement>(null);
  const heroRef = useRef<HTMLElement>(null);
  const signInRef = useRef<HTMLButtonElement>(null);
  const quickSignIn = useRef<HTMLButtonElement>(null);
  const [pastHero, setPastHero] = useState(false);
  const touch = useRef<number | null>(null);
  const formId = useId();

  const go = useCallback((i: number) => setIndex(((i % total) + total) % total), [total]);

  useEffect(() => {
    if (paused || open || registering) return;
    const t = window.setInterval(() => setIndex((i) => (i + 1) % total), LOGIN_CAROUSEL.intervalMs);
    return () => clearInterval(t);
  }, [paused, open, registering, total]);

  // The username gets the focus when the form opens, unless the person (or a password manager)
  // is already typing in the form by the time the next frame comes
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement;
      if (!active || active === document.body) userRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const reveal = (mode: 'sign-in' | 'register') => {
    pageRef.current?.scrollTo({ top: 0, behavior: 'auto' });
    if (mode === 'sign-in') setOpen(true);
    else setRegistering(true);
  };

  const restoreSignInFocus = () => requestAnimationFrame(() => {
    const button = signInRef.current?.getClientRects().length ? signInRef.current : quickSignIn.current;
    button?.focus();
  });

  // The next photo is fetched ahead of time
  useEffect(() => {
    const next = LOGIN_CAROUSEL.photos[(index + 1) % total];
    if (!next) return;
    const img = new Image();
    img.src = photo(next, window.matchMedia('(orientation: portrait)').matches ? 'p' : 'l');
  }, [index, total]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || signingOut) return;
    const u = cleanLine(username, LOGIN_USERNAME_MAX);
    const p = cleanPassword(password, LOGIN_PASSWORD_MAX);
    if (!u || !p) {
      setError(m.errors['login-failed']({}));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await login(u, p);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  const close = () => {
    setOpen(false);
    setError(null);
    restoreSignInFocus();
  };

  const slide = slides[index];

  return (
    <main className="login-page" ref={pageRef} onScroll={(event) => {
      setPastHero(event.currentTarget.scrollTop > (heroRef.current?.offsetHeight ?? 0) * 0.75);
    }}>
    {!open && !registering && <div className={`login-quick-actions ${pastHero ? 'is-pinned' : ''}`}>
      <button ref={quickSignIn} type="button" className="btn btn-filled login-quick-signin" disabled={signingOut} aria-controls={formId}
        onClick={() => reveal('sign-in')}>{m.login.signIn}</button>
      {registration && <button type="button" className="btn btn-tonal" onClick={() => reveal('register')}>{m.register.button}</button>}
    </div>}
    <section ref={heroRef}
      className="login"
      onTouchStart={(e) => (touch.current = e.touches[0]?.clientX ?? null)}
      onTouchEnd={(e) => {
        const start = touch.current;
        const end = e.changedTouches[0]?.clientX;
        touch.current = null;
        if (start === null || end === undefined || open) return;
        if (Math.abs(end - start) > LOGIN_CAROUSEL.swipePx) go(index + (end < start ? 1 : -1));
      }}
    >
      {allowReset && reset && <PasswordReset token={token} close={closeReset} />}
      <div className="login-photos" aria-hidden="true">
        {LOGIN_CAROUSEL.photos.slice(0, total).map((name, i) => (
          <picture key={name} className={`login-photo ${i === index ? 'is-active' : ''} ${paused ? 'is-still' : ''}`}>
            <source media="(orientation: portrait)" srcSet={photo(name, 'p')} />
            <img src={photo(name, 'l')} alt="" decoding="async" fetchPriority={i === 0 ? 'high' : 'low'} loading={i === 0 ? 'eager' : 'lazy'} draggable={false} />
          </picture>
        ))}
        <div className="login-shade" />
      </div>

      <header className="login-top">
        <div className="login-brand">
          <Logo className="w-9 h-9" />
          <span>{m.app.name}</span>
        </div>
        <LanguageButton className="login-lang" showCode />
      </header>

      <section className="login-caption" aria-roledescription="carousel" aria-label={m.app.tagline}>
        <div key={index} className="login-caption-text" aria-live={paused ? 'polite' : 'off'}>
          <p className="login-caption-count">{m.login.slide({ n: index + 1, total })}</p>
          <h2>{slide?.title}</h2>
          <p>{slide?.text}</p>
        </div>
        <div className="login-controls">
          <IconButton icon={paused ? 'play' : 'pause'} label={paused ? m.login.play : m.login.pause} onClick={() => setPaused((p) => !p)} className="login-ctl" />
          <div className="login-dots" role="group" aria-label={m.login.slide({ n: index + 1, total })}>
            {Array.from({ length: total }, (_, i) => (
              <button key={i} type="button" className={`login-dot ${i === index ? 'is-active' : ''}`} aria-label={m.login.goTo({ n: i + 1 })} aria-current={i === index ? 'true' : undefined} onClick={() => go(i)} />
            ))}
          </div>
        </div>
        <a className="login-tour-link" href="#login-tour">{landingMessages(locale).tour} <Icon name="arrowDown" /></a>
      </section>

      <section className={`login-card ${open || registering ? 'is-open' : ''} ${registering ? 'is-register' : ''}`} aria-labelledby={`${formId}-title`}>
        <h1 id={`${formId}-title`} className="login-title">
          {registering ? m.register.title : open ? m.login.title : m.login.welcome}
        </h1>
        {!registering && <p className="login-tagline">{m.app.tagline}</p>}
        {registering ? (
          <RegisterForm
            onDone={() => {
              setRegistering(false);
              restoreSignInFocus();
            }}
          />
        ) : !open ? (
          <div className="login-choices">
            <button ref={signInRef} type="button" className="btn btn-filled login-reveal" aria-expanded={false} aria-controls={formId} disabled={signingOut} onClick={() => setOpen(true)}>
              <Icon name="login" />
              {m.login.signIn}
            </button>
            {registration && (
              <button type="button" className="btn btn-outlined login-reveal" onClick={() => setRegistering(true)}>
                <Icon name="personAdd" />
                {m.register.button}
              </button>
            )}
          </div>
        ) : (
          <form id={formId} className="login-form" onSubmit={(e) => void submit(e)} noValidate>
            <div className="field">
              <label htmlFor={`${formId}-user`} className="field-label">
                {m.login.username}
              </label>
              <div className="field-box">
                <Icon name="person" className="field-icon" />
                <input
                  ref={userRef}
                  id={`${formId}-user`}
                  name="username"
                  autoComplete="username"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  maxLength={LOGIN_USERNAME_MAX}
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? `${formId}-error` : undefined}
                  required
                />
              </div>
            </div>
            <div className="field">
              <label htmlFor={`${formId}-pass`} className="field-label">
                {m.login.password}
              </label>
              <div className="field-box">
                <Icon name="key" className="field-icon" />
                <input
                  id={`${formId}-pass`}
                  name="password"
                  type={show ? 'text' : 'password'}
                  autoComplete="current-password"
                  maxLength={LOGIN_PASSWORD_MAX}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? `${formId}-error` : undefined}
                  required
                />
                <IconButton icon={show ? 'visibilityOff' : 'visibility'} label={show ? m.login.hidePassword : m.login.showPassword} aria-pressed={show} onClick={() => setShow((v) => !v)} className="field-trailing" />
              </div>
            </div>
            {error && (
              <p id={`${formId}-error`} className="login-error" role="alert">
                <Icon name="error" />
                {error}
              </p>
            )}
            {allowReset && <button type="button" className="btn btn-text" onClick={() => setReset(true)}>{v8Messages(locale).reset.title}</button>}
            <div className="login-actions">
              <button type="button" className="btn btn-text" onClick={close} disabled={busy}>
                {m.common.back}
              </button>
              <button type="submit" className="btn btn-filled" disabled={busy || signingOut}>
                {busy ? <Busy /> : <Icon name="arrowForward" />}
                {busy ? m.login.signingIn : m.login.submit}
              </button>
            </div>
            <p className="login-remember">{m.login.remember}</p>
          </form>
        )}
      </section>
    </section>
    <LandingTour />
    </main>
  );
}
