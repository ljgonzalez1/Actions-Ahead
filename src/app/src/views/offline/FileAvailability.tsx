import { useStore } from '../../app/store.ts';
import { useI18n } from '../../i18n/index.ts';

/**
 * Offline, each file of a step says that it opens online (REQ_OFFLINE_OPEN: «if there are attachments
 * not downloaded, keep their references and show a specific state for each attachment»): the
 * original files are never kept on the device (its room goes to the site, the plan and the
 * thumbnails, which stay visible). Online it shows nothing.
 */
export function FileAvailability() {
  const { m } = useI18n();
  const offline = useStore((s) => s.conn === 'offline' || s.offline.source === 'local');
  if (!offline) return null;
  return <span className="file-availability is-missing">{m.areas.offline.fileOnline}</span>;
}
