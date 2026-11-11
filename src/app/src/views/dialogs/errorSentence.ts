import type { ErrorInfo } from '../../app/types.ts';
import type { useI18n } from '../../i18n/index.ts';

type Messages = ReturnType<typeof useI18n>['m'];

/**
 * The sentence of an error in the person's language. A code this build has no sentence for (a newer
 * server, an error added by another area) gives the generic sentence instead of breaking the dialog.
 */
export function errorSentence(m: Messages, info: Pick<ErrorInfo, 'code' | 'params'>): string {
  if (info.code === 'unknown') return m.common.unknownError;
  const fn = (m.errors as Record<string, ((p: ErrorInfo['params']) => string) | undefined>)[info.code];
  return typeof fn === 'function' ? fn(info.params ?? {}) : m.common.unknownError;
}
