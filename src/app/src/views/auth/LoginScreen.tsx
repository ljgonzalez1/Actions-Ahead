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
import { forgetResetToken, RecoverRequestForm, ResetPasswordForm, takeResetToken } from './PasswordRecovery.tsx';
import { LandingSections } from './Landing.tsx';
import { RegisterForm } from './RegisterForm.tsx';

/**
 * (REQ_LANDING): the sign-in is the first screen of a longer landing page that explains the app;
 * the card keeps its place on computers, and a bar on top keeps «Sign in» and «Request an account»
 * at hand while scrolling (top right on phones, without covering the content).
 *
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

export function LoginScreen() {
  const { m } = useI18n();
  const slides = m.login.slides;
  const total = Math.min(slides.length, LOGIN_CAROUSEL.photos.length);
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(() => reducedMotion());
  const [open, setOpen] = useState(false);
  const [registering, setRegistering] = useState(false);
  const registration = useStore((st) => st.config?.registration ?? false);
  // REQ_RECOVER_PASSWORD: offered only when the server says the mail is on and verified
  const recovery = useStore((st) => st.config?.passwordReset ?? false);
  const [resetToken, setResetToken] = useState<string | null>(takeResetToken);
  const [recovering, setRecovering] = useState<'request' | 'reset' | null>(() => (takeResetToken() ? 'reset' : null));
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const userRef = useRef<HTMLInputElement>(null);
  const signInRef = useRef<HTMLButtonElement>(null);
  const cardRef = useRef<HTMLElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  // REQ_LANDING: while the card is out of view, the bar on top keeps «Sign in» and «Request an account» at hand
  const [cardHidden, setCardHidden] = useState(false);
  useEffect(() => {
    const card = cardRef.current;
    if (!card || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([e]) => setCardHidden(!(e?.isIntersecting ?? true)), { root: scrollerRef.current, threshold: 0.25 });
    io.observe(card);
    return () => io.disconnect();
  }, []);
  /** From the bar or the end of the page: back to the card, with the chosen form open */
  const reach = (what: 'signIn' | 'register') => {
    setRecovering(null);
    setError(null);
    if (what === 'signIn') {
      setRegistering(false);
      setOpen(true);
    } else {
      setOpen(false);
      setRegistering(true);
    }
    const behavior: ScrollBehavior = reducedMotion() ? 'auto' : 'smooth';
    requestAnimationFrame(() => cardRef.current?.scrollIntoView({ behavior, block: 'nearest' }));
  };
  const touch = useRef<number | null>(null);
  const formId = useId();

  const go = useCallback((i: number) => setIndex(((i % total) + total) % total), [total]);

  useEffect(() => {
    if (paused || open || registering || recovering) return;
    const t = window.setInterval(() => setIndex((i) => (i + 1) % total), LOGIN_CAROUSEL.intervalMs);
    return () => clearInterval(t);
  }, [paused, open, registering, recovering, total]);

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

  // The next photo is fetched ahead of time
  useEffect(() => {
    const next = LOGIN_CAROUSEL.photos[(index + 1) % total];
    if (!next) return;
    const img = new Image();
    img.src = photo(next, window.matchMedia('(orientation: portrait)').matches ? 'p' : 'l');
  }, [index, total]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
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
    requestAnimationFrame(() => signInRef.current?.focus());
  };

  /** Back to the choices of the card (the recovery link, if any, is not used again) */
  const endRecovery = () => {
    forgetResetToken();
    setResetToken(null);
    setRecovering(null);
    setOpen(false);
    requestAnimationFrame(() => signInRef.current?.focus());
  };

  const slide = slides[index];
  const r = m.areas.services.recovery;
  const l = m.areas.flows.landing;
  const cardOpen = open || registering || recovering !== null;

  return (
    <div ref={scrollerRef} className={`landing ${cardHidden ? 'card-hidden' : ''}`}>
      <header className="landing-bar">
        <a className="skip-link" href="#login-card">
          {l.skip}
        </a>
        <div className="login-brand">
          <Logo className="w-9 h-9" />
          <span>{m.app.name}</span>
        </div>
        <nav className="landing-access" aria-label={l.accessLabel}>
          <LanguageButton className="login-lang" showCode />
          <button type="button" className="btn btn-filled btn-sm landing-access-btn" onClick={() => reach('signIn')}>
            <Icon name="login" />
            <span>{m.login.signIn}</span>
          </button>
          {registration && (
            <button type="button" className="btn btn-tonal btn-sm landing-access-btn" onClick={() => reach('register')}>
              <Icon name="personAdd" />
              <span>{l.register}</span>
            </button>
          )}
        </nav>
      </header>
      <main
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
        <div className="login-photos" aria-hidden="true">
          {LOGIN_CAROUSEL.photos.slice(0, total).map((name, i) => (
            <picture key={name} className={`login-photo ${i === index ? 'is-active' : ''} ${paused ? 'is-still' : ''}`}>
              <source media="(orientation: portrait)" srcSet={photo(name, 'p')} />
              <img src={photo(name, 'l')} alt="" decoding="async" fetchPriority={i === 0 ? 'high' : 'low'} loading={i === 0 ? 'eager' : 'lazy'} draggable={false} />
            </picture>
          ))}
          <div className="login-shade" />
        </div>

        {/* The access bar lives above the hero (sticky): this keeps the first row of the grid */}
        <div className="login-top-space" aria-hidden="true" />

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
        </section>

        <section ref={cardRef} id="login-card" className={`login-card ${cardOpen ? 'is-open' : ''} ${registering || recovering ? 'is-register' : ''}`} aria-labelledby={`${formId}-title`}>
          <h1 id={`${formId}-title`} className="login-title">
            {recovering === 'reset' ? r.resetTitle : recovering === 'request' ? r.title : registering ? m.register.title : open ? m.login.title : m.login.welcome}
          </h1>
          {!registering && !recovering && <p className="login-tagline">{m.app.tagline}</p>}
          {recovering === 'reset' && resetToken ? (
            <ResetPasswordForm
              token={resetToken}
              onDone={endRecovery}
              onAskNew={() => {
                forgetResetToken();
                setResetToken(null);
                setRecovering('request');
              }}
            />
          ) : recovering === 'request' ? (
            <RecoverRequestForm onDone={endRecovery} />
          ) : registering ? (
            <RegisterForm
              onDone={() => {
                setRegistering(false);
                requestAnimationFrame(() => signInRef.current?.focus());
              }}
            />
          ) : !open ? (
            <div className="login-choices">
              <button ref={signInRef} type="button" className="btn btn-filled login-reveal" aria-expanded={false} aria-controls={formId} onClick={() => setOpen(true)}>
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
              <div className="login-actions">
                <button type="button" className="btn btn-text" onClick={close} disabled={busy}>
                  {m.common.back}
                </button>
                <button type="submit" className="btn btn-filled" disabled={busy}>
                  {busy ? <Busy /> : <Icon name="arrowForward" />}
                  {busy ? m.login.signingIn : m.login.submit}
                </button>
              </div>
              <p className="login-remember">{m.login.remember}</p>
              {recovery && (
                <button
                  type="button"
                  className="btn btn-text self-start"
                  onClick={() => {
                    setError(null);
                    setRecovering('request');
                  }}
                  disabled={busy}
                >
                  <Icon name="key" />
                  {r.forgot}
                </button>
              )}
            </form>
          )}
        </section>
        <a className="landing-more-cue" href="#landing-more">
          <Icon name="expandMore" />
          <span className="landing-more-text">
            <span>{l.more}</span>
            <small>{l.moreHint}</small>
          </span>
        </a>
      </main>
      <LandingSections registration={registration} onSignIn={() => reach('signIn')} onRegister={() => reach('register')} />
    </div>
  );
}
