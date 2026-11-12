import { ADMIN_MESSAGE } from '@plan/config';
import type { AdminMessagePreview, AdminMessageRequest, AdminUser } from '@plan/core';
import { useDeferredValue, useMemo, useRef, useState } from 'react';
import { ApiError } from '../../app/api.ts';
import { newOpId } from '../../app/ops.ts';
import { servicesApi } from '../../app/servicesApi.ts';
import { useStore } from '../../app/store.ts';
import { errorText, showSnack } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { messageRequestOf, sameMessage, type MessageForm } from '../../lib/servicesForms.ts';
import { AvatarImage, initialsOf } from '../auth/AvatarPicker.tsx';
import { SelectField, TextArea, TextField } from '../ui/Field.tsx';
import { Icon } from '../ui/Icon.tsx';
import { Busy } from '../ui/Lottie.tsx';
import { deliveryOutcome } from './mailText.ts';
import '../../styles/services.css';

/**
 * A message from the administrator to one person (AP2_CORREO_MENSAJES). The preview shows the
 * recipient's address as the server resolves it and whether e-mails can leave now; sending
 * repeats what the preview showed (address and mail settings), so a change in between stops it
 * and asks for a new preview. One identifier per message: a double click or a retry after a lost
 * answer never sends it twice.
 */

const nameOf = (u: Pick<AdminUser, 'profile' | 'username'>): string => [u.profile.firstNames, u.profile.lastNames].filter(Boolean).join(' ') || u.username;

function matches(u: AdminUser, q: string): boolean {
  if (!q) return true;
  const text = [u.username, u.profile.firstNames, u.profile.lastNames, u.profile.email].filter(Boolean).join(' ').toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .every((w) => text.includes(w));
}

export function MessagesPanel() {
  const { m } = useI18n();
  const t = m.areas.admin.messages;
  const users = useStore((s) => s.admin?.users ?? []);
  const [search, setSearch] = useState('');
  const query = useDeferredValue(search.trim());
  const [form, setForm] = useState<MessageForm>({ userId: null, subject: '', body: '' });
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState<'preview' | 'send' | null>(null);
  const [preview, setPreview] = useState<{ req: AdminMessageRequest; view: AdminMessagePreview } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ tone: 'ok' | 'info' | 'warn' | 'error'; text: string } | null>(null);
  const [sent, setSent] = useState(false);
  /** The identifier of this message: kept across retries, renewed for another message */
  const opId = useRef(newOpId());

  const candidates = useMemo(() => users.filter((u) => u.status !== 'pending' && matches(u, query)).sort((a, b) => nameOf(a).localeCompare(nameOf(b))), [users, query]);
  const req = messageRequestOf(form);
  const fresh = !!preview && sameMessage(preview.req, req);

  const set =
    <K extends keyof MessageForm>(k: K) =>
    (v: MessageForm[K]) => {
      setForm((f) => ({ ...f, [k]: v }));
      setResult(null);
    };

  const askPreview = async () => {
    setTried(true);
    setError(null);
    if (!req) return;
    setBusy('preview');
    try {
      setPreview({ req, view: await servicesApi.previewMessage(req) });
    } catch (e) {
      setPreview(null);
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const send = async () => {
    if (!preview || !fresh || !preview.view.recipient.email) return;
    setBusy('send');
    setError(null);
    setResult(null);
    const address = preview.view.recipient.email;
    try {
      const r = await servicesApi.sendMessage({ ...preview.req, opId: opId.current, expectedEmail: address, expectedRevision: preview.view.mailRevision });
      const outcome = deliveryOutcome(m, r.delivery);
      if (!outcome) {
        setResult({ tone: 'ok', text: t.sent({ address }) });
        setSent(true);
        showSnack(t.sent({ address }));
      } else if (outcome.tone === 'info') {
        setResult({ tone: 'info', text: t.queued({ address }) });
        setSent(true);
      } else setResult(outcome);
    } catch (e) {
      // Something changed after the preview: a new one is needed (the text stays)
      if (e instanceof ApiError && (e.code === 'mail-recipient-changed' || e.code === 'mail-config-changed')) setPreview(null);
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const another = () => {
    opId.current = newOpId();
    setForm({ userId: null, subject: '', body: '' });
    setPreview(null);
    setResult(null);
    setSent(false);
    setTried(false);
  };

  const working = busy !== null;
  const recipient = preview?.view.recipient;
  const chosen = users.find((u) => u.id === form.userId) ?? null;

  return (
    <section className="admin-panel stack" aria-labelledby="admin-messages-title">
      <div className="admin-panel-head">
        <div className="min-w-0">
          <h2 id="admin-messages-title" className="admin-panel-title">
            {t.title}
          </h2>
          <p className="muted small">{t.hint}</p>
        </div>
      </div>

      <form
        className="card stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void askPreview();
        }}
      >
        {users.length === 0 ? (
          <p className="admin-empty">{t.noUsers}</p>
        ) : (
          <div className="grid-2">
            <TextField label={t.search} type="search" icon="search" value={search} onChange={setSearch} maxLength={80} disabled={sent} />
            <SelectField
              label={t.recipient}
              value={form.userId === null ? '' : String(form.userId)}
              onChange={(v) => set('userId')(v ? Number(v) : null)}
              options={[{ value: '', label: candidates.length ? t.choose : t.noMatch }, ...[...candidates, ...(chosen && !candidates.includes(chosen) ? [chosen] : [])].map((u) => ({ value: String(u.id), label: `${nameOf(u)} (${u.username})` }))]}
              error={tried && form.userId === null ? t.invalid : null}
              disabled={sent}
            />
          </div>
        )}
        <TextField label={t.subject} value={form.subject} onChange={set('subject')} maxLength={ADMIN_MESSAGE.subjectMax} required disabled={sent} error={tried && !form.subject.trim() ? t.invalid : null} />
        <TextArea label={t.body} value={form.body} onChange={set('body')} maxLength={ADMIN_MESSAGE.bodyMax} rows={8} required hint={`${form.body.length} / ${ADMIN_MESSAGE.bodyMax}`} error={tried && !form.body.trim() ? t.invalid : null} />
        {!sent && (
          <div className="row-wrap">
            <button type="submit" className="btn btn-tonal" disabled={working}>
              {busy === 'preview' ? <Busy /> : <Icon name="visibility" />}
              {busy === 'preview' ? t.previewing : t.preview}
            </button>
          </div>
        )}
      </form>

      {preview && recipient && (
        <section className="card stack" aria-labelledby="message-preview-title" aria-live="polite">
          <h3 id="message-preview-title" className="form-section-title">
            <Icon name="mail" />
            {t.previewTitle}
          </h3>
          {!fresh && (
            <p className="callout callout-warn" role="status">
              <Icon name="warning" />
              {t.stale}
            </p>
          )}
          <div className="svc-recipient">
            <AvatarImage url={chosen?.avatar?.url ?? null} initials={initialsOf(null, null, recipient.username)} alt={m.areas.services.avatar.alt({ name: recipient.name ?? recipient.username })} />
            <div className="min-w-0">
              <p className="small muted">{t.to}</p>
              <p className="text-strong">{recipient.name ?? recipient.username}</p>
              <p className="small">{recipient.email ?? t.noEmail}</p>
            </div>
          </div>
          <p className="text-strong">{preview.view.subject}</p>
          <pre className="svc-preview-text">{preview.view.text}</pre>
          {!preview.view.ready && (
            <p className="callout callout-warn" role="status">
              <Icon name="warning" />
              {t.notReady}
            </p>
          )}
          {!sent && (
            <div className="row-wrap">
              <button type="button" className="btn btn-filled" onClick={() => void send()} disabled={working || !fresh || !preview.view.ready || !recipient.email}>
                {busy === 'send' ? <Busy /> : <Icon name="arrowForward" />}
                {busy === 'send' ? t.sending : t.send}
              </button>
            </div>
          )}
        </section>
      )}

      {error && (
        <p className="callout callout-error" role="alert">
          <Icon name="error" />
          {error}
        </p>
      )}
      {result && (
        <p className={`callout callout-${result.tone === 'ok' ? 'ok' : result.tone === 'info' ? 'info' : result.tone === 'warn' ? 'warn' : 'error'}`} role={result.tone === 'error' ? 'alert' : 'status'}>
          <Icon name={result.tone === 'ok' ? 'checkCircle' : result.tone === 'error' ? 'error' : 'info'} />
          {result.text}
        </p>
      )}
      {sent && (
        <div className="row-wrap">
          <button type="button" className="btn btn-tonal" onClick={another}>
            <Icon name="editNote" />
            {t.another}
          </button>
        </div>
      )}
    </section>
  );
}
