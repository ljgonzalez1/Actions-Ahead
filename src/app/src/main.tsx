import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { installErrorHandlers, reportError } from './app/errors.ts';
import { boot } from './app/session.ts';
import { bootShare, isShareRoute, shareTokenOf } from './app/share.ts';
import { getState } from './app/store.ts';
import { initLocale, setHourCycle } from './i18n/index.ts';
import './styles/index.css';
import { App } from './views/App.tsx';
import { ErrorBoundary } from './views/ui/ErrorBoundary.tsx';

/**
 * The site starts underneath the splash: the language first (only its messages are
 * downloaded), then the app renders while the session and the plan load. The splash is told
 * when everything is on the screen (see App).
 *
 * (REQ_LOAD_RENDER): the copy kept on the device and a bounded check of the server run in
 * parallel with the animation; the first usable view (the server's or the local copy) or an
 * actionable error takes the splash away.
 */
async function start(): Promise<void> {
  installErrorHandlers();
  // The start has its own watchdog (app/session.ts), which never replaces a copy on the screen
  // 12 or 24 hours as this device last had it (the account's choice arrives with the session)
  setHourCycle(getState().prefs.hourCycle);
  await initLocale();
  const root = document.getElementById('root');
  if (!root) throw new Error('#root is missing');
  // Above the outermost boundary (its own panel failed): the static error page
  createRoot(root, { onUncaughtError: (error, info) => reportError(error, 'react', { scope: 'fatal', componentStack: info.componentStack ?? '' }) }).render(
    <StrictMode>
      <ErrorBoundary scope="app">
        <App />
      </ErrorBoundary>
    </StrictMode>,
  );
  // A shared link (/shr/{16 lowercase letters and digits}, REQ_SHARE_PATH): the read-only view, without a session
  if (isShareRoute(location.pathname)) await bootShare(shareTokenOf(location.pathname));
  else await boot();
}

// A start that failed: the notice of the app when it is on the screen, else the error page
void start().catch((e: unknown) => {
  reportError(e, 'start', { scope: 'start' });
  window.__splash?.done();
});
