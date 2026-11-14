import { ASSISTANT_TEXT_LIMITS } from '@plan/config';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AssistantDraft } from '@plan/core';
import { assistantTextFits, cleanAssistantRequest } from '@plan/core/policy';
import { api } from './api.ts';
import { readLocalAssistantDraft, writeLocalAssistantDraft, type LocalAssistantDraft } from './offline.ts';

const SAVE_DELAY_MS = 850;
type Mode = 'create' | 'update';
type Field = 'request' | 'structure';
type DraftText = Pick<AssistantDraft, Field>;
type DraftStatus = 'loading' | 'local' | 'saved' | 'syncing' | 'conflict' | 'storage-error';

/** A durable per-account, per-plan request. A local edit never overwrites a newer server draft silently. */
export function useAssistantDraft(uid: string | null, mode: Mode, planUid: string, online: boolean) {
  const [text, setText] = useState<DraftText>({ request: '', structure: '' });
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState<DraftStatus>('loading');
  const latest = useRef<DraftText>({ request: '', structure: '' });
  const revision = useRef(0);
  const changes = useRef(0);
  const lastLocalWrite = useRef(0);
  const dirty = useRef(false);
  const remote = useRef<AssistantDraft | null>(null);
  const remoteLoaded = useRef(false);
  const loadingServer = useRef(false);
  const savingServer = useRef(false);
  const conflict = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const active = useRef(true);

  const persistLocal = useCallback(async (value: DraftText, changed: boolean): Promise<boolean> => {
    if (!uid) return false;
    const savedAt = Math.max(Date.now(), lastLocalWrite.current + 1);
    lastLocalWrite.current = savedAt;
    const local: LocalAssistantDraft = { ...value, serverVersion: revision.current, savedAt, dirty: changed };
    try {
      await writeLocalAssistantDraft(uid, mode, planUid, local);
      return true;
    } catch {
      if (active.current) setStatus('storage-error');
      return false;
    }
  }, [uid, mode, planUid]);

  const flush = useCallback(async (): Promise<void> => {
    if (!uid || !online || !remoteLoaded.current || savingServer.current || !dirty.current || conflict.current) return;
    const snapshot = latest.current;
    if (!assistantTextFits(cleanAssistantRequest(snapshot.request), ASSISTANT_TEXT_LIMITS.request) ||
        !assistantTextFits(cleanAssistantRequest(snapshot.structure), ASSISTANT_TEXT_LIMITS.structure)) return;
    savingServer.current = true;
    const number = changes.current;
    if (active.current) setStatus('syncing');
    try {
      const saved = await api.saveAssistantDraft(mode, planUid, snapshot.request, snapshot.structure, revision.current);
      if (!active.current) return;
      revision.current = saved.revision;
      remote.current = saved;
      if (changes.current === number) {
        dirty.current = false;
        if (await persistLocal(snapshot, false) && active.current) setStatus('saved');
      } else {
        if (await persistLocal(latest.current, true) && active.current) setStatus('local');
      }
    } catch {
      if (!active.current) return;
      // A failed write is not proof that it was not applied: retrieve the server revision first.
      remoteLoaded.current = false;
      try {
        const confirmed = await api.assistantDraft(mode, planUid);
        if (!active.current) return;
        remote.current = confirmed;
        remoteLoaded.current = true;
        if (confirmed.request === latest.current.request && confirmed.structure === latest.current.structure) {
          revision.current = confirmed.revision;
          dirty.current = false;
          if (await persistLocal(latest.current, false) && active.current) setStatus('saved');
        } else if (confirmed.revision !== revision.current) {
          conflict.current = true;
          if (active.current) setStatus('conflict');
        } else if (active.current) setStatus('local');
      } catch {
        if (active.current) setStatus('local');
      }
    } finally {
      savingServer.current = false;
      if (dirty.current && !conflict.current && changes.current !== number && active.current) {
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => { timer.current = null; void flush(); }, SAVE_DELAY_MS);
      }
    }
  }, [uid, online, mode, planUid, persistLocal]);

  const schedule = useCallback((): void => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { timer.current = null; void flush(); }, SAVE_DELAY_MS);
  }, [flush]);

  useEffect(() => {
    active.current = true;
    let cancelled = false;
    const load = async () => {
      if (!uid) { setReady(true); setStatus('local'); return; }
      try {
        const local = await readLocalAssistantDraft(uid, mode, planUid);
        if (cancelled) return;
        if (local && changes.current === 0) {
          const value = { request: local.request, structure: local.structure };
          latest.current = value;
          setText(value);
          revision.current = local.serverVersion;
          lastLocalWrite.current = Math.max(lastLocalWrite.current, local.savedAt);
          dirty.current = local.dirty;
        }
      } catch {
        if (!cancelled) setStatus('storage-error');
      }
      if (!cancelled) {
        setReady(true);
        setStatus((s) => s === 'storage-error' ? s : 'local');
      }
    };
    void load();
    return () => {
      cancelled = true;
      active.current = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [uid, mode, planUid]);

  useEffect(() => { if (!online) remoteLoaded.current = false; }, [online]);

  useEffect(() => {
    if (!ready || !uid || !online || loadingServer.current || remoteLoaded.current || conflict.current) return;
    loadingServer.current = true;
    let cancelled = false;
    const reconcile = async () => {
      try {
        const confirmed = await api.assistantDraft(mode, planUid);
        if (cancelled) return;
        remoteLoaded.current = true;
        remote.current = confirmed;
        if (!dirty.current && changes.current === 0) {
          latest.current = { request: confirmed.request, structure: confirmed.structure };
          setText(latest.current);
          revision.current = confirmed.revision;
          if (await persistLocal(latest.current, false) && active.current) setStatus('saved');
        } else if (dirty.current && confirmed.request === latest.current.request && confirmed.structure === latest.current.structure) {
          revision.current = confirmed.revision;
          dirty.current = false;
          if (await persistLocal(latest.current, false) && active.current) setStatus('saved');
        } else if (dirty.current && confirmed.revision !== revision.current) {
          conflict.current = true;
          if (active.current) setStatus('conflict');
        } else if (dirty.current) schedule();
      } catch {
        // Keep the local draft and retry when authenticated connectivity returns.
      } finally {
        loadingServer.current = false;
      }
    };
    void reconcile();
    return () => { cancelled = true; };
  }, [ready, uid, online, mode, planUid, persistLocal, schedule]);

  const updateField = (field: Field, value: string): void => {
    const next = { ...latest.current, [field]: value };
    latest.current = next;
    setText(next);
    changes.current++;
    dirty.current = true;
    if (status !== 'conflict') setStatus('local');
    void persistLocal(next, true);
    if (status !== 'conflict') schedule();
  };

  const loadServer = (): void => {
    const confirmed = remote.current;
    if (!confirmed) return;
    const next = { request: confirmed.request, structure: confirmed.structure };
    latest.current = next;
    setText(next);
    changes.current++;
    revision.current = confirmed.revision;
    dirty.current = false;
    conflict.current = false;
    setStatus('saved');
    void persistLocal(next, false);
  };

  /** Must be called only after an explicit user confirmation. */
  const keepLocal = (): void => {
    const confirmed = remote.current;
    if (!confirmed) return;
    revision.current = confirmed.revision;
    dirty.current = true;
    changes.current++;
    conflict.current = false;
    setStatus('local');
    void persistLocal(latest.current, true);
    schedule();
  };

  return { ...text, setRequest: (value: string) => updateField('request', value), setStructure: (value: string) => updateField('structure', value), ready, status, loadServer, keepLocal };
}
