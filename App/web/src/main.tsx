import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { installErrorHandlers, reportError, startBootWatchdog } from './app/errors.ts';
import { initPwa } from './app/pwa.ts';
import { boot } from './app/session.ts';
import { initPwa } from './app/pwa.ts';
import { bootShare, shareTokenOf } from './app/share.ts';
import { getState } from './app/store.ts';
import { initLocale, setHourCycle } from './i18n/index.ts';
import './styles/index.css';
import { App } from './views/App.tsx';
import { ErrorBoundary } from './views/ui/ErrorBoundary.tsx';

/**
 * The site starts underneath the splash: the language first (only its messages are
 * downloaded), then the app renders while the session and the plan load. The splash is told
 * when everything is on the screen (see App).
 */
async function start(): Promise<void> {
  installErrorHandlers();
  initPwa();
  startBootWatchdog();
  // Register the service worker independently of locale, authentication and API startup.
  // A failed bootstrap must not leave the installed/offline app without its worker.
  initPwa();
  // 12 or 24 hours as this device last had it (the account's choice arrives with the session)
  setHourCycle(getState().prefs.hourCycle);
  await initLocale();
  const root = document.getElementById('root');
  if (!root) throw new Error('#root is missing');
  createRoot(root).render(
    <StrictMode>
      <ErrorBoundary scope="app">
        <App />
      </ErrorBoundary>
    </StrictMode>,
  );
  // A shared link (…/{16 lowercase letters and digits}): the read-only view, without a session
  const token = shareTokenOf(location.pathname);
  if (token) await bootShare(token);
  else await boot();
}

void start().catch((e: unknown) => {
  reportError(e, 'start');
  window.__splash?.done();
});
