import { useStore } from '../../app/store.ts';
import { useI18n } from '../../i18n/index.ts';
import { Icon } from './Icon.tsx';

/**
 * The small notice of the connection with the server (REQ_NOTICE_CONNECTION): «Lost connection with
 * the server» after 30 s without contact, «Connection with the server recovered» for a few seconds
 * when it comes back. It takes very little space and never covers anything that can be tapped.
 */
export function ConnNotice() {
  const { m } = useI18n();
  const notice = useStore((s) => s.connNotice);
  return (
    <div className="conn-notice-slot" role="status" aria-live="polite">
      {notice && (
        <span className={`conn-notice conn-notice-${notice}`}>
          <Icon name={notice === 'lost' ? 'cloudOff' : 'cloud'} size="0.95em" />
          {notice === 'lost' ? m.connection.lost : m.connection.recovered}
        </span>
      )}
    </div>
  );
}
