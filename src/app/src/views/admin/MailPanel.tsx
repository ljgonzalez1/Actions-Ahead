import { ERROR_REPORTS, MAIL_SETTINGS, PROFILE_POLICY } from '@plan/config';
import type { ErrorMailLimitView, MailOutboxEntry, MailSettingsView, MailTestResponse } from '@plan/core';
import { useCallback, useEffect, useState } from 'react';
import { ApiError } from '../../app/api.ts';
import { servicesApi } from '../../app/servicesApi.ts';
import { useStore } from '../../app/store.ts';
import { confirmAction, errorText, showSnack } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { dayTime } from '../../lib/format.ts';
import { codeOf, MAIL_SECURITIES, mailFormDirty, mailFormOf, mailProblems, mailRequestOf, senderHintOf, testAddressOf, withSmtp2GoDefaults, type MailForm, type PasswordMode } from '../../lib/servicesForms.ts';
import { Section, Segmented, SelectField, Switch, TextField } from '../ui/Field.tsx';
import { Icon } from '../ui/Icon.tsx';
import { Busy } from '../ui/Lottie.tsx';
import { deliveryOutcome, OUTBOX_TAGS, outboxKind, RETRYABLE, STATUS_TAGS } from './mailText.ts';
import '../../styles/services.css';

/**
 * The mail server of the app (REQ_MAIL_PANEL, REQ_MAIL_VERIFY): the administration is the
 * only place where it is set. «Save» stores the settings (the password is never shown again);
 * «Send test» sends a code with the saved settings to an address, and entering that code verifies
 * them. Any change of the server or of the sender needs a new verification; until then nothing
 * reaches people (tests excepted). What was typed is kept when something fails.
 */

const PASSWORD_MODES: readonly PasswordMode[] = ['keep', 'replace', 'remove'];

function Outbox({ entries, onReload }: { entries: MailOutboxEntry[] | null; onReload: () => Promise<void> }) {
  const { m } = useI18n();
  const o = m.areas.admin.mail.outbox;
  const [busy, setBusy] = useState<number | null>(null);
  const retry = (e: MailOutboxEntry) => {
    const run = async () => {
      setBusy(e.id);
      try {
        await servicesApi.retryOutbox(e.id);
        showSnack(o.retried);
      } catch (err) {
        showSnack(errorText(err), undefined, 'error');
      } finally {
        setBusy(null);
        await onReload();
      }
    };
    // It may have arrived: sending it again could duplicate it, so it is asked first
    if (e.status === 'ambiguous') confirmAction({ title: o.retryAmbiguousTitle, message: o.retryAmbiguousHint, confirm: o.retry, onConfirm: run });
    else void run();
  };
  return (
    <section className="card stack" aria-labelledby="mail-outbox-title">
      <div className="admin-panel-head">
        <h3 id="mail-outbox-title" className="form-section-title min-w-0">
          <Icon name="history" />
          {o.title}
        </h3>
        <button type="button" className="btn btn-text btn-sm" onClick={() => void onReload()}>
          <Icon name="refresh" />
          {o.refresh}
        </button>
      </div>
      {entries === null ? (
        <Busy />
      ) : !entries.length ? (
        <p className="admin-empty">{o.empty}</p>
      ) : (
        <ul className="svc-list">
          {entries.map((e) => (
            <li key={e.id} className="svc-row">
              <div className="svc-row-main">
                <p className="text-strong">{outboxKind(m, e.kind)}</p>
                <p className="small muted">
                  {e.to} · {e.sentAt ? o.sentAt({ when: dayTime(e.sentAt) }) : dayTime(e.createdAt)}
                  {e.attempts > 0 ? ` · ${o.attempts({ n: e.attempts })}` : ''}
                  {e.nextAttemptAt && e.status === 'pending' ? ` · ${o.nextAt({ when: dayTime(e.nextAttemptAt) })}` : ''}
                </p>
                {e.error && <p className="small field-hint">{e.error}</p>}
              </div>
              <span className={`tag tag-status ${OUTBOX_TAGS[e.status]}`}>{o.status[e.status]}</span>
              {RETRYABLE.includes(e.status) && (
                <button type="button" className="btn btn-tonal btn-sm" onClick={() => retry(e)} disabled={busy !== null}>
                  {busy === e.id ? <Busy /> : <Icon name="refresh" />}
                  {o.retry}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * The daily limit of error e-mails to the administrator (ERROR_REPORTS): the value of the server
 * (ERROR_MAIL_DAILY_MAX) until one is saved here; «Use the value of the server» restores it
 */
export function ErrorMails() {
  const { m } = useI18n();
  const t = m.areas.admin.mail.errorMails;
  const email = useStore((s) => s.session?.profile.email ?? '');
  const [view, setView] = useState<ErrorMailLimitView | null>(null);
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const adopt = (v: ErrorMailLimitView) => {
    setView(v);
    setValue(String(v.dailyMax));
    setError(null);
  };
  useEffect(() => {
    let live = true;
    servicesApi
      .errorMailLimit()
      .then((v) => live && adopt(v))
      .catch((e: unknown) => live && setLoadError(`${t.loadFailed} ${errorText(e)}`));
    return () => {
      live = false;
    };
  }, [t.loadFailed]);
  if (loadError)
    return (
      <p className="callout callout-error" role="alert">
        <Icon name="error" />
        {loadError}
      </p>
    );
  if (!view) return <Busy />;
  const typed = value.trim();
  const n = /^\d{1,4}$/.test(typed) ? Number(typed) : Number.NaN;
  const valid = Number.isInteger(n) && n >= ERROR_REPORTS.dailyMaxMin && n <= ERROR_REPORTS.dailyMaxMax;
  const save = async (dailyMax: number | null) => {
    if (dailyMax !== null && !valid) {
      setError(t.invalid({ min: ERROR_REPORTS.dailyMaxMin, max: ERROR_REPORTS.dailyMaxMax }));
      return;
    }
    setBusy(true);
    try {
      adopt(await servicesApi.saveErrorMailLimit({ dailyMax }));
      showSnack(t.saved);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card stack" aria-labelledby="mail-errors-title">
      <h3 id="mail-errors-title" className="form-section-title">
        <Icon name="report" />
        {t.title}
      </h3>
      <p className="field-hint">{t.hint}</p>
      {!email && (
        <p className="callout callout-warn" role="status">
          <Icon name="warning" />
          {t.noAddress}
        </p>
      )}
      <form
        className="admin-toolbar"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void save(n);
        }}
      >
        <TextField
          label={t.dailyMax}
          hint={view.source === 'env' ? t.fromEnv({ n: view.envDailyMax }) : t.fromAdmin({ n: view.envDailyMax })}
          value={value}
          onChange={(v) => {
            setValue(v);
            setError(null);
          }}
          inputMode="numeric"
          autoComplete="off"
          maxLength={4}
          error={error}
        />
        <button type="submit" className="btn btn-tonal" disabled={busy || typed === String(view.dailyMax)}>
          {busy ? <Busy /> : <Icon name="save" />}
          {t.save}
        </button>
        {view.source === 'admin' && (
          <button type="button" className="btn btn-text" onClick={() => void save(null)} disabled={busy}>
            <Icon name="undo" />
            {t.restore}
          </button>
        )}
      </form>
      <p className="small muted" role="status">
        {t.sentToday({ n: view.sentToday, max: view.dailyMax })}
      </p>
    </section>
  );
}

export function MailPanel() {
  const { m } = useI18n();
  const t = m.areas.admin.mail;
  const session = useStore((s) => s.session);
  const [view, setView] = useState<MailSettingsView | null>(null);
  const [form, setForm] = useState<MailForm | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState<'save' | 'test' | 'verify' | 'load' | null>('load');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [testTo, setTestTo] = useState(session?.profile.email ?? '');
  const [attempt, setAttempt] = useState<MailTestResponse['attempt'] | null>(null);
  const [testNote, setTestNote] = useState<{ tone: 'ok' | 'info' | 'warn' | 'error'; text: string } | null>(null);
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState<string | null>(null);
  const [outbox, setOutbox] = useState<MailOutboxEntry[] | null>(null);

  const adopt = (v: MailSettingsView) => {
    setView(v);
    setForm(mailFormOf(v));
    setAttempt(v.pendingTest);
    setTried(false);
    setConflict(false);
  };

  const load = useCallback(async () => {
    setBusy('load');
    try {
      adopt(await servicesApi.mailSettings());
      setLoadError(null);
    } catch (e) {
      setLoadError(errorText(e));
    } finally {
      setBusy(null);
    }
  }, []);

  const loadOutbox = useCallback(async () => {
    try {
      setOutbox((await servicesApi.outbox()).entries);
    } catch (e) {
      setOutbox([]);
      showSnack(`${t.outbox.loadFailed} ${errorText(e)}`, undefined, 'error');
    }
  }, [t.outbox.loadFailed]);

  useEffect(() => {
    void load();
    void loadOutbox();
  }, [load, loadOutbox]);

  if (!view || !form)
    return (
      <section className="admin-panel stack" aria-labelledby="admin-mail-title">
        <h2 id="admin-mail-title" className="admin-panel-title">
          {t.title}
        </h2>
        {loadError ? (
          <div className="callout callout-error" role="alert">
            <Icon name="error" />
            <span>
              {t.loadFailed} {loadError}
            </span>
            <button type="button" className="btn btn-text btn-sm" onClick={() => void load()}>
              {m.common.retry}
            </button>
          </div>
        ) : (
          <Busy />
        )}
      </section>
    );

  const set =
    <K extends keyof MailForm>(k: K) =>
    (v: MailForm[K]) =>
      setForm((f) => (f ? { ...f, [k]: v } : f));
  const problems = mailProblems(form, view.passwordSet);
  const shown = tried ? problems : {};
  const problemText = (k: keyof typeof problems) => (shown[k] ? t.problems[shown[k]] : null);
  const dirty = mailFormDirty(form, view);
  const hint = senderHintOf(form.fromAddress);

  const save = async () => {
    setTried(true);
    const req = mailRequestOf(form, view);
    if (!req) return;
    setBusy('save');
    setSaveError(null);
    try {
      const next = await servicesApi.saveMail(req);
      const changed = next.revision !== view.revision;
      adopt(next);
      showSnack(changed ? t.savedChanged : t.saved);
      if (changed) {
        setTestNote(null);
        setCode('');
      }
    } catch (e) {
      // The typed values stay; a save made elsewhere offers to load what is saved now
      setConflict(e instanceof ApiError && e.code === 'mail-conflict');
      setSaveError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const test = async () => {
    const to = testAddressOf(testTo);
    setTestNote(null);
    if (!to) {
      setTestNote({ tone: 'error', text: t.test.addressInvalid });
      return;
    }
    setBusy('test');
    try {
      const r = await servicesApi.testMail({ to, revision: view.revision });
      setAttempt(r.attempt);
      setCode('');
      setCodeError(null);
      const outcome = deliveryOutcome(m, r.delivery);
      if (!outcome) setTestNote({ tone: 'ok', text: t.test.sent({ address: r.attempt.to }) });
      else if (outcome.tone === 'info') setTestNote({ tone: 'info', text: t.test.queued });
      else setTestNote(outcome);
    } catch (e) {
      setTestNote({ tone: 'error', text: errorText(e) });
      if (e instanceof ApiError && (e.code === 'mail-conflict' || e.code === 'mail-config-changed')) void load();
    } finally {
      setBusy(null);
      void loadOutbox();
    }
  };

  const verify = async () => {
    if (!attempt) return;
    const c = codeOf(code);
    if (!c) {
      setCodeError(t.test.codeInvalid({ n: MAIL_SETTINGS.code.digits }));
      return;
    }
    setBusy('verify');
    setCodeError(null);
    try {
      adopt(await servicesApi.verifyMail({ attemptId: attempt.attemptId, code: c }));
      setAttempt(null);
      setCode('');
      setTestNote({ tone: 'ok', text: t.test.verified });
      showSnack(t.test.verified);
    } catch (e) {
      setCodeError(errorText(e));
      // A code that can no longer work: a new test is needed
      if (e instanceof ApiError && ['mail-code-expired', 'mail-code-stale', 'mail-code-used', 'mail-code-attempts'].includes(e.code)) setAttempt(null);
      else if (e instanceof ApiError && e.code === 'mail-code-wrong' && attempt) setAttempt({ ...attempt, attemptsLeft: Number(e.extra.params?.['attemptsLeft'] ?? e.extra.params?.['n'] ?? attempt.attemptsLeft - 1) });
    } finally {
      setBusy(null);
    }
  };

  const working = busy !== null;

  return (
    <section className="admin-panel stack" aria-labelledby="admin-mail-title">
      <div className="admin-panel-head">
        <div className="min-w-0">
          <h2 id="admin-mail-title" className="admin-panel-title">
            {t.title}
          </h2>
          <p className="muted small">{t.hint}</p>
        </div>
        <span className={`tag tag-status svc-status ${STATUS_TAGS[view.status]}`}>
          <Icon name={view.status === 'ready' ? 'checkCircle' : view.status === 'disabled' ? 'block' : 'warning'} />
          {t.status[view.status]}
        </span>
      </div>
      <p className={`callout ${view.status === 'ready' ? 'callout-ok' : 'callout-info'}`} role="status">
        <Icon name="info" />
        <span>
          {t.statusHint[view.status]}
          {view.verified && view.verifiedAt && view.verifiedTo ? ` ${t.verifiedOn({ when: dayTime(view.verifiedAt), address: view.verifiedTo })}` : ''}
        </span>
      </p>

      <form
        className="card stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Switch label={t.enabled} hint={t.enabledHint} checked={form.enabled} onChange={set('enabled')} disabled={working} />
        <Section title={t.server} icon="network" id="mail-server">
          <p className="field-hint">{t.smtp2go({ host: MAIL_SETTINGS.defaults.host, port: MAIL_SETTINGS.defaults.port })}</p>
          <div className="grid-2">
            <TextField label={t.host} value={form.host} onChange={set('host')} maxLength={MAIL_SETTINGS.hostMax} autoComplete="off" spellCheck={false} required error={problemText('host')} />
            <TextField label={t.port} value={form.port} onChange={set('port')} inputMode="numeric" maxLength={5} autoComplete="off" required error={problemText('port')} />
          </div>
          <SelectField label={t.security} value={form.security} onChange={set('security')} options={MAIL_SECURITIES.map((s) => ({ value: s, label: t.securities[s] }))} error={problemText('security')} />
          <button type="button" className="btn btn-text btn-sm self-start" onClick={() => setForm((f) => (f ? withSmtp2GoDefaults(f) : f))} disabled={working}>
            <Icon name="undo" />
            {t.useSmtp2Go}
          </button>
        </Section>
        <Section title={t.auth} icon="key" id="mail-auth">
          <TextField label={t.user} value={form.authUser} onChange={set('authUser')} maxLength={MAIL_SETTINGS.userMax} autoComplete="off" spellCheck={false} error={problemText('authUser')} />
          {!view.secretsKey && (
            <p className="callout callout-warn">
              <Icon name="warning" />
              {t.noSecretsKey}
            </p>
          )}
          {view.passwordSet ? (
            <>
              <p className="field-hint">{t.passwordStored}</p>
              <Segmented label={t.passwordChoice} value={form.passwordMode} onChange={set('passwordMode')} options={PASSWORD_MODES.map((p) => ({ value: p, label: t.passwordModes[p] }))} />
              {form.passwordMode === 'replace' && (
                <TextField label={t.newPassword} type="password" value={form.password} onChange={set('password')} autoComplete="new-password" maxLength={MAIL_SETTINGS.passwordMax} disabled={!view.secretsKey} error={problemText('password')} />
              )}
            </>
          ) : (
            <TextField
              label={t.password}
              hint={t.passwordNone}
              type="password"
              value={form.password}
              onChange={set('password')}
              autoComplete="new-password"
              maxLength={MAIL_SETTINGS.passwordMax}
              disabled={!view.secretsKey}
              error={problemText('password')}
            />
          )}
        </Section>
        <Section title={t.sender} icon="mail" id="mail-sender">
          <TextField
            label={t.fromAddress}
            hint={t.fromAddressHint}
            type="email"
            inputMode="email"
            value={form.fromAddress}
            onChange={set('fromAddress')}
            maxLength={PROFILE_POLICY.emailMax}
            autoComplete="off"
            required
            error={problemText('fromAddress')}
          />
          {hint === 'not-no-reply' && (
            <p className="callout callout-warn">
              <Icon name="warning" />
              {t.notNoReply}
            </p>
          )}
          <TextField label={t.fromName} hint={t.fromNameHint} value={form.fromName} onChange={set('fromName')} maxLength={MAIL_SETTINGS.fromNameMax} autoComplete="off" error={problemText('fromName')} />
        </Section>
        {saveError && (
          <div className="callout callout-error" role="alert">
            <Icon name="error" />
            <span>{saveError}</span>
            {conflict && (
              <button type="button" className="btn btn-text btn-sm" onClick={() => void load()}>
                {t.reload}
              </button>
            )}
          </div>
        )}
        <div className="row-wrap">
          <button type="submit" className="btn btn-filled" disabled={working || !dirty}>
            {busy === 'save' ? <Busy /> : <Icon name="save" />}
            {busy === 'save' ? t.saving : t.save}
          </button>
        </div>
      </form>

      <section className="card stack" aria-labelledby="mail-test-title">
        <h3 id="mail-test-title" className="form-section-title">
          <Icon name="checkCircle" />
          {t.test.title}
        </h3>
        <p className="field-hint">{t.test.hint}</p>
        {dirty && (
          <p className="callout callout-warn" role="status">
            <Icon name="warning" />
            {t.unsaved}
          </p>
        )}
        <form
          className="admin-toolbar"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void test();
          }}
        >
          <TextField label={t.test.to} type="email" inputMode="email" autoComplete="email" value={testTo} onChange={setTestTo} maxLength={PROFILE_POLICY.emailMax} />
          <button type="submit" className="btn btn-tonal" disabled={working || dirty}>
            {busy === 'test' ? <Busy /> : <Icon name="mail" />}
            {busy === 'test' ? t.test.sending : t.test.send}
          </button>
        </form>
        {testNote && (
          <p className={`callout callout-${testNote.tone === 'ok' ? 'ok' : testNote.tone === 'info' ? 'info' : testNote.tone === 'warn' ? 'warn' : 'error'}`} role={testNote.tone === 'error' ? 'alert' : 'status'}>
            <Icon name={testNote.tone === 'ok' ? 'checkCircle' : testNote.tone === 'error' ? 'error' : 'info'} />
            {testNote.text}
          </p>
        )}
        {attempt && (
          <form
            className="admin-toolbar"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void verify();
            }}
          >
            <TextField
              label={t.test.code}
              hint={`${t.test.codeHint({ n: MAIL_SETTINGS.code.digits })} ${t.test.expires({ when: dayTime(attempt.expiresAt) })} ${t.test.attemptsLeft({ n: attempt.attemptsLeft })}`}
              value={code}
              onChange={setCode}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={MAIL_SETTINGS.code.digits + 4}
              className="svc-code"
              error={codeError}
            />
            <button type="submit" className="btn btn-filled" disabled={working}>
              {busy === 'verify' ? <Busy /> : <Icon name="check" />}
              {busy === 'verify' ? t.test.verifying : t.test.verify}
            </button>
          </form>
        )}
      </section>

      <ErrorMails />

      <Outbox entries={outbox} onReload={loadOutbox} />
    </section>
  );
}
