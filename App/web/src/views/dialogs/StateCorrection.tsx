import type { CorrectionPreview, CorrectionRequest, StateExceptionRule } from '@plan/core';
import { correctionMessages } from '@plan/i18n';
import { useEffect, useState } from 'react';
import { api } from '../../app/api.ts';
import { mergeRecords, planOf } from '../../app/plan.ts';
import { getState, useStore } from '../../app/store.ts';
import { advanceHead, checkNow } from '../../app/sync.ts';
import type { Dialog } from '../../app/types.ts';
import { closeDialog, errorText, openNode, showSnack } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { BlockerList } from '../sheet/BlockerList.tsx';
import { Modal } from '../ui/Modal.tsx';

export function StateCorrection({ dialog }: { dialog: Extract<Dialog, { kind: 'correction' }> }) {
  const { m, fmt, locale } = useI18n();
  const copy = correctionMessages(locale);
  const plan = useStore(planOf);
  const connected = useStore((state) => state.conn === 'live');
  const { uid, target } = dialog;
  const [request, setRequest] = useState<CorrectionRequest>(() => ({ uid, target, version: getState().nodes[uid]?.version ?? 0 }));
  const [preview, setPreview] = useState<CorrectionPreview | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const key = plan?.uidToId[uid];
  const action = target === 'done' ? m.sheet.check : m.sheet.uncheck;
  const rules: Record<StateExceptionRule, string> = {
    manual: m.status.blocked, condition: m.status.blocked, 'not-before': m.sheet.notBefore, late: m.status.late, deadline: m.sheet.deadline,
  };
  useEffect(() => {
    let active = true;
    setError(null);
    setPreview(null);
    void api.previewCorrection(request).then((next) => { if (active) setPreview(next); })
      .catch((problem: unknown) => { if (active) setError(errorText(problem)); });
    return () => { active = false; };
  }, [request]);
  async function refresh() {
    setSending(true);
    try {
      await checkNow();
      setRequest({ uid, target, version: getState().nodes[uid]?.version ?? 0 });
    } finally {
      setSending(false);
    }
  }
  async function save() {
    if (sending || !connected || !preview?.token || !reason.trim()) return;
    setSending(true);
    setError(null);
    try {
      const result = await api.applyCorrection({ ...request, token: preview.token, reason: reason.trim() });
      mergeRecords(result.records);
      advanceHead(result);
      closeDialog();
      showSnack(m.intents[target === 'done' ? 'done' : 'unchecked']({ title: key ? plan?.nodes[key]?.title ?? '' : '' }));
    } catch (problem) {
      setPreview(null);
      setError(errorText(problem));
    } finally {
      setSending(false);
    }
  }
  return <Modal title={copy.title} icon="history" size="md" onClose={closeDialog} locked={sending}>
    <form className="stack" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <p className="text-strong">{key ? plan?.nodes[key]?.title : ''} · {action}</p>
      {error && <p role="alert">{error}</p>}
      {!preview && !error && <p role="status">{m.common.loading}</p>}
      {preview && <>
        {plan && <BlockerList plan={plan} analysis={preview.diagnosis} navigate={(id) => { closeDialog(); openNode(id, { sheet: true, reveal: true }); }} />}
        {preview.timer && <p>{copy.timer} · <time dateTime={preview.timer}>{fmt.dateTime(preview.timer)} · {preview.timer}</time></p>}
        {preview.token && target === 'pending' && preview.timer !== undefined && <p>{copy.pause}</p>}
        {!!preview.rules.length && <p>{copy.scope} · {preview.rules.map((rule) => rules[rule]).join(', ')}</p>}
        {!!preview.affected && <section>
          <h3>{copy.affected} · {fmt.number(preview.affected)}</h3>
          <ul>{preview.effects.map(({ id, before, after }) => <li key={id}>{plan?.nodes[id]?.title ?? id} · {m.status[before]} → {m.status[after]}</li>)}</ul>
          {preview.affected > preview.effects.length && <p>{m.upload.more({ n: preview.affected - preview.effects.length })}</p>}
        </section>}
        {preview.token ? <label className="field-label">{copy.reason}
          <input type="text" value={reason} required maxLength={240} className="field-box" disabled={sending} onChange={(event) => setReason(event.target.value)} />
        </label> : <p role="status">{copy.unavailable}</p>}
      </>}
      <div className="dialog-actions">
        <button type="button" className="btn btn-text" onClick={closeDialog} disabled={sending}>{m.common.cancel}</button>
        {!preview?.token && <button type="button" className="btn btn-tonal" onClick={() => void refresh()} disabled={sending || !connected}>{copy.refresh}</button>}
        <button type="submit" className="btn btn-filled" disabled={sending || !connected || !preview?.token || !reason.trim()}>{m.common.confirm}</button>
      </div>
    </form>
  </Modal>;
}
