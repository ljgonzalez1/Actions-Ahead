import type { StorageFailure } from '@plan/core';
import { useI18n } from '../../i18n/index.ts';
import { Icon } from '../ui/Icon.tsx';
import '../../styles/services.css';

/**
 * A stored file that could not be shown (AP2_S3_RECUPERAR): why (missing, denied, temporary) and,
 * when trying again can help, «Try again». Only this file is affected: the rest of the view works.
 */
export function FileProblem({ failure, onRetry }: { failure: StorageFailure; onRetry?: () => void }) {
  const { m } = useI18n();
  const t = m.areas.services.files;
  return (
    <div className={`file-problem callout ${failure === 'temporary' ? 'callout-warn' : 'callout-error'}`} role="alert">
      <p>
        <Icon name={failure === 'missing' ? 'cloudOff' : failure === 'denied' ? 'lock' : 'warning'} />
        {t[failure]}
      </p>
      {failure !== 'missing' && onRetry && (
        <button type="button" className="btn btn-tonal btn-sm" onClick={onRetry}>
          <Icon name="refresh" />
          {t.retry}
        </button>
      )}
    </div>
  );
}
