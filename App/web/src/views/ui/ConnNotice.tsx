import { copyPendingProgress, discardPendingProgress } from '../../app/offlineProgress.ts';
import { useStore } from '../../app/store.ts';
import { useI18n } from '../../i18n/index.ts';
import { Icon } from './Icon.tsx';

/**
 * The small notice of the connection with the server (APP_AVISO_CONEXION): «Lost connection with
 * the server» after 30 s without contact, «Connection with the server recovered» for a few seconds
 * when it comes back. It takes very little space and never covers anything that can be tapped.
 */
export function ConnNotice() {
  const { m, fmt, locale } = useI18n();
  const notice = useStore((s) => s.connNotice);
  const saved = useStore((s) => s.conn === 'offline' ? s.offlineSavedAt : null);
  const count = useStore((s) => s.offlineCount);
  const review = useStore((s) => s.offlineReview);
  const es = locale.startsWith('es');
  return (
    <div className="conn-notice-slot" role="status" aria-live="polite">
      {count > 0 && <span className="conn-notice">
        {review ? (es ? 'Cambios por revisar' : 'Changes to review') : (es ? 'Cambios pendientes' : 'Pending changes')} ({count})
        {review && <><button type="button" onClick={() => void copyPendingProgress()}>{m.common.copy}</button>
          <button type="button" onClick={() => { if (window.confirm(m.leave.unsaved)) void discardPendingProgress(); }}>{m.common.delete}</button></>}
      </span>}
      {notice && (
        <span className={`conn-notice conn-notice-${notice}`}>
          <Icon name={notice === 'lost' ? 'cloudOff' : 'cloud'} size="0.95em" />
          {notice === 'lost' ? m.connection.lost : m.connection.recovered}
          {saved && notice === 'lost' ? ` · ${fmt.dateTime(new Date(saved))}` : ''}
        </span>
      )}
    </div>
  );
}
