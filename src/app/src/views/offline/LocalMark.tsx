import { useStore } from '../../app/store.ts';
import { useI18n } from '../../i18n/index.ts';
import { Icon } from '../ui/Icon.tsx';

/** «Local change»: a step changed only on this device, not confirmed by the server yet (REQ_OFFLINE_QUEUE) */
export function LocalMark({ uid }: { uid: string }) {
  const { m } = useI18n();
  const local = useStore((s) => s.offline.localUids[uid] === true);
  if (!local) return null;
  return (
    <span className="local-mark" title={m.areas.offline.localHint}>
      <Icon name="history" size="0.9em" />
      {m.areas.offline.localMark}
      <span className="sr-only">: {m.areas.offline.localHint}</span>
    </span>
  );
}
