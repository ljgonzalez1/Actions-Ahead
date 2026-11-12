/**
 * AP2_PWA_GUIA_NAVEGADORES + AP2_PWA_GUIA_APPLE: which illustrated guide to show when the browser's
 * own install window cannot be opened. The browser is guessed from the user agent (only to choose
 * the guide: nothing else depends on it); when the guess is not sure the guide offers a picker.
 * The steps and names are localized (m.areas.flows.install.guides); the pictures of each step are
 * drawn locally (views/dialogs/install/GuideIcon.tsx), never downloaded.
 */

export const GUIDE_IDS = ['chrome-android', 'samsung', 'edge', 'firefox-android', 'chrome-desktop', 'firefox-windows', 'safari-ios', 'ios-other', 'safari-mac', 'in-app', 'other'] as const;
export type GuideId = (typeof GUIDE_IDS)[number];

/** The picture of each step (same number of steps in every language: checked by a test) */
export type GuidePicture = 'kebab' | 'dots' | 'hamburger' | 'share-ios' | 'add-home' | 'install-bar' | 'confirm' | 'copy' | 'safari' | 'menu-file' | 'dock' | 'open-browser' | 'info';

export const GUIDE_PICTURES: Readonly<Record<GuideId, readonly GuidePicture[]>> = {
  'chrome-android': ['kebab', 'install-bar', 'confirm'],
  samsung: ['hamburger', 'add-home', 'confirm'],
  edge: ['install-bar', 'dots', 'confirm'],
  'firefox-android': ['kebab', 'add-home', 'confirm'],
  'chrome-desktop': ['install-bar', 'kebab', 'confirm'],
  'firefox-windows': ['install-bar', 'confirm', 'info'],
  'safari-ios': ['share-ios', 'add-home', 'confirm'],
  'ios-other': ['share-ios', 'copy', 'safari'],
  'safari-mac': ['menu-file', 'confirm', 'dock'],
  'in-app': ['info', 'open-browser', 'confirm'],
  other: ['info', 'copy', 'info'],
};

/** Guides that offer to copy the address of the app (to open it in another browser) */
export const GUIDES_WITH_COPY: ReadonlySet<GuideId> = new Set(['ios-other', 'in-app', 'other']);

export interface BrowserGuess {
  guide: GuideId;
  /** false: the guide offers to choose the browser first */
  sure: boolean;
}

/** The guide for a user agent (and the touch points: iPadOS says «Macintosh») */
export function guessInstallGuide(ua: string, maxTouchPoints = 0): BrowserGuess {
  const ipadOs = /Macintosh/.test(ua) && maxTouchPoints > 1;
  const ios = /iPhone|iPad|iPod/.test(ua) || ipadOs;
  const android = /Android/i.test(ua);
  const inApp = /FBAN|FBAV|Instagram|Line\/|WhatsApp|Twitter|LinkedInApp|TikTok|Snapchat|; ?wv\)/.test(ua);
  if (inApp) return { guide: 'in-app', sure: true };
  if (ios) {
    if (/CriOS|FxiOS|EdgiOS|OPiOS|YaBrowser|DuckDuckGo|GSA\//.test(ua)) return { guide: 'ios-other', sure: true };
    return /Safari\//.test(ua) ? { guide: 'safari-ios', sure: true } : { guide: 'ios-other', sure: false };
  }
  if (android) {
    if (/SamsungBrowser/.test(ua)) return { guide: 'samsung', sure: true };
    if (/Firefox\//.test(ua)) return { guide: 'firefox-android', sure: true };
    if (/EdgA\//.test(ua)) return { guide: 'edge', sure: true };
    if (/Chrome\//.test(ua)) return { guide: 'chrome-android', sure: !/OPR\/|Brave|YaBrowser|UCBrowser/.test(ua) };
    return { guide: 'chrome-android', sure: false };
  }
  if (/Edg\//.test(ua)) return { guide: 'edge', sure: true };
  if (/Firefox\//.test(ua)) return /Windows/.test(ua) ? { guide: 'firefox-windows', sure: true } : { guide: 'other', sure: true };
  if (/Chrome\/|Chromium\//.test(ua)) return { guide: 'chrome-desktop', sure: !/OPR\/|YaBrowser|Vivaldi/.test(ua) };
  if (/Macintosh/.test(ua) && /Safari\//.test(ua)) return { guide: 'safari-mac', sure: true };
  return { guide: 'other', sure: false };
}

/** The address to open in another browser (the start of the app, never the current view's data) */
export function appAddress(loc: Pick<Location, 'origin'>, base = '/'): string {
  return `${loc.origin}${base.startsWith('/') ? base : `/${base}`}`;
}
