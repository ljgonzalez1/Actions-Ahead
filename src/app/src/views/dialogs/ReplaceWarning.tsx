import { useI18n } from '../../i18n/index.ts';
import { Icon } from '../ui/Icon.tsx';

/** The warning of a replacement (APP_REEMPLAZO_ADVERTENCIA): what the current plan has and would probably lose */
export function ReplaceWarning({ lines, steps, files }: { lines: number; steps: number; files: number }) {
  const { m } = useI18n();
  return (
    <div className="callout callout-error replace-warning" role="note">
      <Icon name="warning" />
      <div>
        <p className="text-strong">{m.routes.warning}</p>
        <p>{m.routes.has({ lines, steps, files })}</p>
        <p className="note">{m.routes.backupNote}</p>
      </div>
    </div>
  );
}
