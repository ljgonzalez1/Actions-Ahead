import { lazy, Suspense, useEffect } from 'react';
import { v8Messages } from '@plan/i18n';
import { chooseStartingTab, logout, retryStart } from '../app/session.ts';
import { useStore } from '../app/store.ts';
import { isIconName } from '../lib/icons.ts';
import { useI18n } from '../i18n/index.ts';
import { DialogHost } from './dialogs/Dialogs.tsx';
import { LoginScreen } from './auth/LoginScreen.tsx';
import { UserApp } from './shell/UserApp.tsx';
import { Celebration } from './ui/Celebration.tsx';
import { ConnNotice } from './ui/ConnNotice.tsx';
import { Icon } from './ui/Icon.tsx';
import { Busy, Lottie } from './ui/Lottie.tsx';
import { Snackbar } from './ui/Snackbar.tsx';

const AdminApp = lazy(() => import('./admin/AdminApp.tsx'));
const ShareApp = lazy(() => import('./share/ShareApp.tsx'));

/** Without connection when the site started: nothing can be done until it comes back */
function OfflineScreen() {
  const { m, locale } = useI18n();
  const problem = useStore((s) => s.offlineCacheProblem);
  return (
    <div className="center-screen">
      <div className="empty-card">
        <Icon name="cloudOff" size="2.5rem" className="text-error" />
        <h1>{m.common.offline}</h1>
        <p>{problem ? v8Messages(locale).offline.cache[problem] : m.offline.body}</p>
        <button type="button" className="btn btn-filled" onClick={() => void retryStart()}>
          <Icon name="refresh" />
          {m.common.retry}
        </button>
      </div>
    </div>
  );
}

/** A long change in progress (a YAML upload, a restore, an update): the screen waits */
function WorkingVeil() {
  const working = useStore((s) => s.working);
  if (!working) return null;
  return (
    <div className="working-veil" role="status" aria-live="polite">
      <div className="working-card">
        <Lottie name="loading" size={5} loop />
        <p>{working}</p>
      </div>
    </div>
  );
}

function StartingTabs() {
  const { m } = useI18n();
  const tabs = useStore((s) => s.tabs);
  return <main className="center-screen">
    <section className="empty-card stack" aria-labelledby="starting-tabs">
      <h1 id="starting-tabs">{m.tabs.choose}</h1>
      <button type="button" className="btn btn-tonal" onClick={() => chooseStartingTab(null)}>
        <Icon name="layers" />{m.tabs.main}
      </button>
      {tabs.map((tab) => <button key={tab.uid} type="button" className="btn btn-tonal" onClick={() => chooseStartingTab(tab.uid)}>
        <Icon name={isIconName(tab.icon) ? tab.icon : 'folder'} />{tab.name}
      </button>)}
      <button type="button" className="btn btn-text" onClick={() => void logout()}>{m.session.logout}</button>
    </section>
  </main>;
}

/** The screens: sign-in (and request for an account), the administration or the plan */
export function App() {
  const bootState = useStore((s) => s.boot);
  const session = useStore((s) => s.session);
  const conn = useStore((s) => s.conn);
  const choosingTab = useStore((s) => s.choosingTab);
  const sharing = useStore((s) => s.share !== null);
  const ready = bootState === 'ready' && session !== undefined;

  // The splash leaves once what is underneath is on the screen (two frames: painted)
  useEffect(() => {
    if (!ready) return;
    let raf = requestAnimationFrame(() => {
      raf = requestAnimationFrame(() => {
        window.__splash?.done();
      });
    });
    return () => cancelAnimationFrame(raf);
  }, [ready]);

  let screen = null;
  // A shared link: its read-only view, whatever the session
  if (ready && sharing)
    screen = (
      <Suspense fallback={<div className="center-screen"><Busy className="busy-lg" /></div>}>
        <ShareApp />
      </Suspense>
    );
  else if (ready) {
    if (session === null) screen = conn === 'offline' ? <OfflineScreen /> : <LoginScreen />;
    else if (session.role === 'admin')
      screen = (
        <Suspense fallback={<div className="center-screen"><Busy className="busy-lg" /></div>}>
          <AdminApp />
        </Suspense>
      );
    else screen = choosingTab ? <StartingTabs /> : <UserApp />;
  }
  return (
    <>
      {screen}
      <DialogHost />
      <Celebration />
      <Snackbar />
      <WorkingVeil />
      <ConnNotice />
    </>
  );
}
