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
 * v0.8.1 (AP2_CARGA_RENDER): the copy kept on the device and a bounded check of the server run in
 * parallel with the animation; the first usable view (the server's or the local copy) or an
 * actionable error takes the splash away.
 */
async function start(): Promise<void> {
  installErrorHandlers();
  // v0.8.1: the start has its own watchdog (app/session.ts), which never replaces a copy on the screen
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
  // A shared link (/shr/{16 lowercase letters and digits}, AP2_COMPARTIR_RUTA): the read-only view, without a session
  if (isShareRoute(location.pathname)) await bootShare(shareTokenOf(location.pathname));
  else await boot();
}

void start().catch((e: unknown) => {
  reportError(e, 'start');
  window.__splash?.done();
});
