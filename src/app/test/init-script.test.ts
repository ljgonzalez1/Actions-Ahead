// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { initScript } from '../vite/init-script.ts';
import { installMatchMedia } from './flows/dom.ts';

/**
 * theme-init.js runs before the first paint: the theme, the sizes, and the key of the viewport that
 * lets the on-screen keyboard resize the page, which Safari does not know (it would log it as an
 * error on every page).
 */

const UA = {
  chromeDesktop: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36',
  chromeAndroid: 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Mobile Safari/537.36',
  firefox: 'Mozilla/5.0 (X11; Linux x86_64; rv:150.0) Gecko/20100101 Firefox/150.0',
  safariMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',
  safariIphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1',
  chromeIphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/150.0.0.0 Mobile/15E148 Safari/604.1',
};
const BASE = 'width=device-width, initial-scale=1, viewport-fit=cover';
const original = navigator.userAgent;

function run(ua: string, dark = false): string {
  document.head.innerHTML = `<meta name="viewport" content="${BASE}">`;
  Object.defineProperty(navigator, 'userAgent', { value: ua, configurable: true });
  installMatchMedia(new Set(dark ? ['(prefers-color-scheme: dark)'] : []));
  new Function(initScript())();
  return document.querySelector('meta[name="viewport"]')?.getAttribute('content') ?? '';
}

afterEach(() => {
  Object.defineProperty(navigator, 'userAgent', { value: original, configurable: true });
  localStorage.clear();
});

describe('theme-init.js', () => {
  it('lets the keyboard resize the page in Chromium and Firefox', () => {
    for (const ua of [UA.chromeDesktop, UA.chromeAndroid, UA.firefox]) expect(run(ua)).toBe(`${BASE}, interactive-widget=resizes-content`);
  });

  it('never gives Safari, nor the other browsers of iOS (WebKit), a key it does not know', () => {
    for (const ua of [UA.safariMac, UA.safariIphone, UA.chromeIphone]) expect(run(ua)).toBe(BASE);
  });

  it('applies the theme of the device, or the one the person chose, before the first paint', () => {
    run(UA.firefox, true);
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    run(UA.firefox, false);
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(document.documentElement.getAttribute('data-ui')).toMatch(/^(phone|desktop)$/);
    expect(document.documentElement.style.getPropertyValue('--text-root')).toMatch(/%|px$/);
  });
});
