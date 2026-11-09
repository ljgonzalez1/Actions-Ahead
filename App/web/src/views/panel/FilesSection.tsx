import type { CompiledPlan } from '@plan/core';
import { useMemo } from 'react';
import { api } from '../../app/api.ts';
import { downloadFile, removeFile } from '../../app/files.ts';
import { useStore } from '../../app/store.ts';
import { confirmAction, openDialog, openEditor, showOnDiagram } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { kindIcon } from '../attachments/AttachmentList.tsx';
import { ThumbImg } from '../attachments/ThumbImg.tsx';
import { Icon } from '../ui/Icon.tsx';
import { IconButton } from '../ui/IconButton.tsx';

/**
 * «Files» section: how much of the space the files use, and every file of the plan, of steps and
 * of lines (biggest first), to free space when it runs out. Deleting a step or a line deletes its
 * files too.
 */
export function FilesSection({ plan }: { plan: CompiledPlan }) {
  const { m, fmt } = useI18n();
  const storage = useStore((s) => s.storage);
  const attachments = useStore((s) => s.attachments);
  const files = useMemo(() => [...attachments].sort((a, b) => b.size - a.size), [attachments]);
  const keyOf = (uid: string) => plan.uidToId[uid];
  const laneOf = (uid: string) => plan.lanes.find((l) => l.uid === uid);
  return (
    <div className="stack pb-6">
      {storage && (
        <div className="card stack-sm">
          <div className="storage-meter" role="meter" aria-valuemin={0} aria-valuemax={storage.quota} aria-valuenow={storage.used} aria-label={m.storage.title}>
            <span style={{ transform: `scaleX(${Math.min(1, storage.used / Math.max(1, storage.quota))})` }} className={storage.used >= storage.quota ? 'full' : storage.used >= storage.warn ? 'warn' : ''} />
          </div>
          <p className="text-strong">{m.storage.usage({ used: fmt.bytes(storage.used), quota: fmt.bytes(storage.quota) })}</p>
          <p className="field-hint">{storage.used >= storage.quota ? m.storage.fullHint : storage.used >= storage.warn ? m.storage.nearHint : m.storage.hint}</p>
        </div>
      )}
      {!files.length && (
        <div className="empty-state">
          <Icon name="attachFile" size="3rem" />
          <p>{m.storage.noFiles}</p>
        </div>
      )}
      <ul className="files-docs">
        {files.map((a) => {
          const line = a.ownerKind === 'line' ? laneOf(a.owner) : undefined;
          const key = a.ownerKind === 'step' ? keyOf(a.owner) : undefined;
          const step = key ? plan.nodes[key] : undefined;
          const ownerName = line?.name ?? step?.title ?? '—';
          return (
            <li key={a.uid} className={`file-row kind-${a.kind}`}>
              <button type="button" className="file-row-main" onClick={() => openDialog({ kind: 'viewer', uid: a.uid, list: files.filter((f) => f.owner === a.owner).map((f) => f.uid) })}>
                <span className="file-row-thumb" aria-hidden="true">
                  {a.thumb ? <ThumbImg src={api.thumbUrl(a.uid)} icon={kindIcon(a.kind)} /> : <Icon name={kindIcon(a.kind)} />}
                </span>
                <span className="file-row-text">
                  <span className="file-name" title={a.name}>
                    <span className="file-name-base">{a.name}</span>
                  </span>
                  <span className="muted small">
                    {fmt.bytes(a.size)} · {line ? `${m.editor.line}: ` : ''}
                    {ownerName}
                  </span>
                </span>
              </button>
              {key && <IconButton icon="route" label={`${m.nav.diagram}: ${step?.title ?? ''}`} onClick={() => showOnDiagram(key)} />}
              {line && <IconButton icon="edit" label={`${m.diagram.editLine}: ${line.name}`} onClick={() => openEditor({ kind: 'line', uid: line.uid, tab: 'files' })} />}
              <IconButton icon="download" label={`${m.attachments.download}: ${a.storedName}`} onClick={() => void downloadFile(a.uid)} />
              <IconButton
                icon="del"
                label={`${m.common.delete}: ${a.name}`}
                onClick={() => confirmAction({ title: m.attachments.confirmDelete({ name: a.name }), message: ownerName, confirm: m.common.delete, danger: true, onConfirm: () => void removeFile(a.uid) })}
              />
            </li>
          );
        })}
      </ul>
    </div>
  );
}
