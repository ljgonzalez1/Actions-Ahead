/**
 * Platform detection, only to show the right instructions (install the app, notifications,
 * camera). No feature depends on it.
 */

export interface Platform {
  ios: boolean;
  ipadOs: boolean;
  android: boolean;
  /** Real Safari (not Chrome/Firefox/Edge for iOS nor a browser inside another app) */
  safari: boolean;
  /** iOS browser that is not Safari (it cannot install web apps) */
  iosOtherBrowser: boolean;
  /** Browser inside another app (Instagram, Facebook, WhatsApp…) */
  inApp: boolean;
  macSafari: boolean;
  firefox: boolean;
  standalone: boolean;
  /** A touch screen is the main input (phones, tablets) */
  touch: boolean;
}

export function detectPlatform(): Platform {
  const ua = navigator.userAgent;
  const ipadOs = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
  const ios = /iPhone|iPad|iPod/.test(ua) || ipadOs;
  const android = /Android/i.test(ua);
  const otherIos = /CriOS|FxiOS|EdgiOS|OPiOS|YaBrowser|DuckDuckGo|GSA\//.test(ua);
  const inApp = /FBAN|FBAV|Instagram|Line\/|WhatsApp|Twitter|LinkedInApp|TikTok|Snapchat|wv\)/.test(ua);
  const safari = ios ? !otherIos && !inApp && /Safari\//.test(ua) : /Safari\//.test(ua) && !/Chrome|Chromium|Edg\/|OPR\//.test(ua);
  const nav = navigator as Navigator & { standalone?: boolean };
  return {
    ios,
    ipadOs,
    android,
    safari,
    iosOtherBrowser: ios && !safari,
    inApp,
    macSafari: !ios && safari && /Macintosh/.test(ua),
    firefox: /Firefox\//.test(ua) && !ios,
    standalone: window.matchMedia('(display-mode: standalone)').matches || window.matchMedia('(display-mode: window-controls-overlay)').matches || nav.standalone === true,
    touch: window.matchMedia('(pointer: coarse)').matches,
  };
}

export const reducedMotion = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
