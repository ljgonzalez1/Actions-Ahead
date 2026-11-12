// @vitest-environment jsdom
import { createElement } from 'react';
import { act } from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { GUIDE_IDS, GUIDE_PICTURES, guessInstallGuide, appAddress } from '../../src/app/installGuide.ts';
import { buttonByText, click, dialogs, flush, installMatchMedia, loadLanguage, mount } from './dom.ts';

/**
 * AP2_PWA_PROMPT (install controller), AP2_PWA_GUIA_NAVEGADORES + AP2_PWA_GUIA_APPLE (guides) and
 * AP2_PWA_QA (automated part): prompt() is called synchronously in the gesture — the fake event
 * throws when it is called outside of it, as browsers do —, each event is used once, and every
 * path (accepted, dismissed, unavailable, error, installed) has its own outcome.
 */

/** A user activation that lasts only while the click handler runs (like a browser's transient activation) */
let activation = false;
function gesture<T>(fn: () => T): T {
  activation = true;
  try {
    return fn();
  } finally {
    activation = false;
  }
}

function fakeInstallEvent(outcome: 'accepted' | 'dismissed' | 'reject' = 'accepted') {
  let prompts = 0;
  const e = new Event('beforeinstallprompt', { cancelable: true }) as Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> };
  e.prompt = () => {
    if (!activation) throw new DOMException('prompt() needs a user gesture', 'NotAllowedError');
    prompts++;
    if (prompts > 1) throw new DOMException('Already prompted', 'InvalidStateError');
    return Promise.resolve();
  };
  e.userChoice = outcome === 'reject' ? Promise.reject(new Error('gone')) : Promise.resolve({ outcome });
  return { e, prompts: () => prompts };
}

let pwa: typeof import('../../src/app/pwa.ts');
let i18n: Awaited<ReturnType<typeof loadLanguage>>;
let media: ReturnType<typeof installMatchMedia>;

beforeAll(async () => {
  media = installMatchMedia();
  i18n = await loadLanguage('en_US');
  pwa = await import('../../src/app/pwa.ts');
});

// Before the controller tests: those mark this page as installed (appinstalled)
describe('the install guide dialog', () => {
  it('the dialog shows the detected guide, lets the person choose another browser, and offers the address to open in Safari', async () => {
    const store = await import('../../src/app/store.ts');
    Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.6723.90 Mobile/15E148 Safari/604.1', configurable: true });
    const { DialogHost } = await import('../../src/views/dialogs/Dialogs.tsx');
    const view = await mount(createElement(DialogHost));
    await act(async () => store.update({ dialog: { kind: 'install', reason: 'unavailable' }, installPrompt: false }));
    const t = i18n.t().areas.flows.install;
    const select = document.querySelector('select') as HTMLSelectElement;
    expect(select.value).toBe('ios-other');
    expect(document.querySelectorAll('.guide-step')).toHaveLength(3);
    expect(document.querySelectorAll('.guide-step svg[aria-hidden="true"]')).toHaveLength(3);
    expect(buttonByText(t.copyAddress)).not.toBeNull();
    await act(async () => {
      select.value = 'safari-mac';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(document.querySelector('.guide-steps')?.textContent).toContain(t.guides['safari-mac'].steps[0]);
    expect(buttonByText(t.copyAddress)).toBeNull();
    await click(buttonByText(i18n.t().common.done));
    expect(dialogs()).toHaveLength(0);
    await view.unmount();
    vi.restoreAllMocks();
  });
});

describe('AP2_PWA_PROMPT · the install controller', () => {
  it('keeps the event from the start (preventDefault) and opens the browser window inside the same gesture', async () => {
    const c = pwa.createInstallController({ standalone: () => false });
    const { e, prompts } = fakeInstallEvent('accepted');
    c.capture(e);
    expect(e.defaultPrevented).toBe(true);
    expect(c.state).toBe('ready');
    const r = gesture(() => c.install());
    expect(r.started).toBe(true);
    expect(prompts()).toBe(1);
    expect(c.state).toBe('prompting');
    if (r.started) expect(await r.result).toBe('accepted');
    expect(c.state).toBe('accepted');
  });

  it('a call after an await (outside the gesture) fails like a browser would: that is why install() never awaits first', async () => {
    const { e } = fakeInstallEvent();
    const late = async () => {
      await Promise.resolve();
      return e.prompt();
    };
    await expect(gesture(late)).rejects.toThrow(/gesture/);
  });

  it('uses each event once: a second tap opens the guide; a new event is kept for the next tap', async () => {
    const c = pwa.createInstallController({ standalone: () => false });
    const first = fakeInstallEvent('dismissed');
    c.capture(first.e);
    const r1 = gesture(() => c.install());
    if (r1.started) expect(await r1.result).toBe('dismissed');
    expect(c.state).toBe('dismissed');
    expect(gesture(() => c.install())).toEqual({ started: false, reason: 'unavailable' });
    expect(first.prompts()).toBe(1);
    const second = fakeInstallEvent('accepted');
    c.capture(second.e);
    const r2 = gesture(() => c.install());
    expect(r2.started).toBe(true);
    expect(second.prompts()).toBe(1);
  });

  it('without an event it is unavailable; a prompt that throws or a choice that fails ends in error', async () => {
    const c = pwa.createInstallController({ standalone: () => false });
    expect(gesture(() => c.install())).toEqual({ started: false, reason: 'unavailable' });
    // Called outside a gesture: the event throws, the controller reports an error
    const thrown = fakeInstallEvent();
    c.capture(thrown.e);
    expect(c.install()).toEqual({ started: false, reason: 'error' });
    expect(c.state).toBe('error');
    const broken = fakeInstallEvent('reject');
    c.capture(broken.e);
    const r = gesture(() => c.install());
    if (r.started) expect(await r.result).toBe('error');
    expect(c.state).toBe('error');
  });

  it('inside the installed app there is nothing to offer (display-mode, navigator.standalone, appinstalled)', () => {
    let standalone = true;
    const c = pwa.createInstallController({ standalone: () => standalone });
    const { e } = fakeInstallEvent();
    c.capture(e);
    expect(c.canPrompt).toBe(false);
    expect(gesture(() => c.install())).toEqual({ started: false, reason: 'installed' });
    standalone = false;
    const other = pwa.createInstallController({ standalone: () => standalone });
    other.capture(fakeInstallEvent().e);
    other.markInstalled();
    expect(other.state).toBe('installed');
    expect(other.canPrompt).toBe(false);
  });

  it('the app’s own install(): the event captured on window is prompted in the click, and a refusal opens nothing on top', async () => {
    pwa.initPwa();
    const store = await import('../../src/app/store.ts');
    const { e, prompts } = fakeInstallEvent('dismissed');
    window.dispatchEvent(e);
    expect(store.getState().installPrompt).toBe(true);
    expect(pwa.installMode()).toBe('prompt');
    gesture(() => pwa.install());
    expect(prompts()).toBe(1);
    await flush();
    expect(store.getState().dialog).toBeNull();
    expect(store.getState().snack?.message).toBe(i18n.t().areas.flows.install.dismissed);
    // No event left: the guide opens
    gesture(() => pwa.install());
    expect(store.getState().dialog).toEqual({ kind: 'install', reason: 'unavailable' });
    window.dispatchEvent(new Event('appinstalled'));
    expect(pwa.installMode()).toBe('installed');
    media.set('(display-mode: standalone)', true);
    expect(pwa.runsStandalone()).toBe(true);
    media.set('(display-mode: standalone)', false);
    await act(async () => store.update({ dialog: null }));
  });
});

describe('AP2_PWA_GUIA_NAVEGADORES + AP2_PWA_GUIA_APPLE · which guide', () => {
  const UA = {
    chromeAndroid: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
    samsung: 'Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36',
    firefoxAndroid: 'Mozilla/5.0 (Android 14; Mobile; rv:132.0) Gecko/132.0 Firefox/132.0',
    chromeMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
    edge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0',
    firefoxWindows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:143.0) Gecko/20100101 Firefox/143.0',
    firefoxLinux: 'Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0',
    safariIphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
    chromeIphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.6723.90 Mobile/15E148 Safari/604.1',
    ipad: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
    instagram: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 350.0.0',
    opera: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 OPR/115.0.0.0',
  };

  it.each([
    [UA.chromeAndroid, 0, 'chrome-android', true],
    [UA.samsung, 0, 'samsung', true],
    [UA.firefoxAndroid, 0, 'firefox-android', true],
    [UA.chromeMac, 0, 'chrome-desktop', true],
    [UA.edge, 0, 'edge', true],
    [UA.firefoxWindows, 0, 'firefox-windows', true],
    [UA.firefoxLinux, 0, 'other', true],
    [UA.safariIphone, 5, 'safari-ios', true],
    [UA.chromeIphone, 5, 'ios-other', true],
    [UA.ipad, 5, 'safari-ios', true],
    [UA.ipad, 0, 'safari-mac', true],
    [UA.instagram, 5, 'in-app', true],
    [UA.opera, 0, 'chrome-desktop', false],
    ['Something/1.0', 0, 'other', false],
  ] as const)('%#: %s → %s', (ua, touch, guide, sure) => {
    expect(guessInstallGuide(ua, touch)).toEqual({ guide, sure });
  });

  it('every guide has its steps and pictures, the same number in every language', async () => {
    const { localeSync } = await import('../../../shared/i18n/src/all.ts');
    for (const code of ['en_US', 'en_GB', 'es_CL', 'fr_CA', 'pt_BR'] as const) {
      const guides = localeSync(code).m.areas.flows.install.guides;
      for (const id of GUIDE_IDS) {
        expect(guides[id].name.length).toBeGreaterThan(2);
        expect(guides[id].steps).toHaveLength(GUIDE_PICTURES[id].length);
      }
    }
    expect(appAddress({ origin: 'https://plan.example' }, '/')).toBe('https://plan.example/');
  });
});
