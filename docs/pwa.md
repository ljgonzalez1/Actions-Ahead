# Installing the app and its icons (AP2_PWA_*)

## Install from one tap (AP2_PWA_PROMPT)

`src/app/src/app/pwa.ts` keeps the browser's `beforeinstallprompt` from the start of the page
(`preventDefault`, so the app offers it with its own button) in an install controller
(`createInstallController`):

- «Install the app» (account menu, Settings → Apps, the install guide) calls `install()` **directly
  in the click/tap handler**; it calls `prompt()` before any `await`, so the browser's own window
  opens in the same gesture.
- Each event is used once; a new event the browser sends later is kept for the next tap.
- `accepted` → a notice; `dismissed` → a notice and nothing on top (the refusal is respected);
  no event (`unavailable`) or a failure (`error`) → the illustrated guide of this browser.
- The offer is hidden inside the installed app: `appinstalled`, `display-mode: standalone` (also
  `window-controls-overlay`, `fullscreen`) and `navigator.standalone` (iOS).

Automated checks: `src/app/test/flows/pwa.test.ts` (a fake event whose `prompt()` throws outside the
gesture, each event once, every outcome, the installed state).

## Guides when the browser cannot open its window (AP2_PWA_GUIA_NAVEGADORES, AP2_PWA_GUIA_APPLE)

`src/app/src/app/installGuide.ts` guesses the browser from the user agent (only to choose the guide)
and the dialog offers a picker when the guess is not sure. Guides (localized in
`shared/i18n/messages/areas/flows.ts`, pictures drawn locally in `views/dialogs/install/GuideIcon.tsx`):
Chrome Android, Samsung Internet, Edge, Firefox Android, Chrome desktop, Firefox Windows, Safari
iPhone/iPad («Share → Add to Home Screen → Open as Web App»), other iOS browsers (their own Share →
Add to Home Screen when offered, otherwise «copy the address» and open it in Safari), Safari Mac
(«File/Share → Add to Dock»), browsers inside other apps, and any other browser. The menu names
follow the current versions of each browser as documented by their vendors; **they were not checked
on the devices** (see the protocol below).

## Icons (AP2_PWA_ICONOS_RECURSOS, AP2_PWA_ICONO_IPHONE, AP2_PWA_ICONOS_OTROS)

One master vector (`src/app/src/app/pwaIcons.ts`: three lines meeting at a station) and one script
(`cd src/app && node scripts/icons.mjs`, sharp from the workspace) produce everything in
`public/icons/`:

| File | Use |
| --- | --- |
| `light/` (white / near-white background) | iPhone and launchers in light mode: `apple-touch-icon.png` (180), `icon-192/512.png`, `maskable-192/512.png`, `icon.svg` |
| `dark/` (black / dark-grey background) | The same in dark mode |
| `contrast/` (blue-green, readable on light and dark wallpapers) | Platforms with one fixed image; the manifest's `maskable` icons |
| `adaptive/icon.svg` | One SVG that follows `prefers-color-scheme` (candidate for Safari 26 and launchers that rasterize SVG) |
| `monochrome-512.png`, `monochrome-96.png` | Themed launchers (Android) and the notification badge |
| `favicon-32.png`, `../favicon.svg` | Browser tabs (the SVG follows the theme) |

How each platform picks:

- **Manifest** (`public/manifest.webmanifest`): `any` → the adaptive SVG and `light/icon-192/512.png`;
  the site server (`serve/server.mjs`) answers `/icons/dark/…` instead of `/icons/light/…` when the
  device asks in dark mode (`Sec-CH-Prefers-Color-Scheme`), so an installation made in dark mode gets
  the dark icon; `maskable` → `contrast/maskable-*.png`; `monochrome` → the silhouette. `id`,
  `start_url` and `scope` stay `/` (one install identity for both appearances).
- **iPhone/iPad**: `<link rel="apple-touch-icon">` points at `light/`; `theme-init.js` (before the first
  paint) and `applyTheme` switch it to `dark/` while the system is dark. iOS reads it when the icon
  is added to the Home Screen; whether a later light ↔ dark switch of the system changes the same
  installed icon depends on the iOS version — that is exactly what the protocol below must record.

Automated checks (`src/app/test/flows/icons.test.ts`): background luminance of light (> 0.85) and dark
(< 0.02), the fixed-contrast background at more than 3:1 against white and black, the glyph at 3:1 or
more on every background, the maskable glyph inside the 80 % safe circle, every file present with its
size, the manifest equal to the spec (192 and 512 for `any` and `maskable`, `monochrome`).

## Device protocol — not run in this environment (mark each result here)

**Install (AP2_PWA_QA):**

1. Chrome/Edge (Android, desktop): with the event available, one tap on «Install the app» opens the
   browser's window; accept → installed app opens from its icon; cancel → no second window; tap again
   → the guide (the event was used); after a new visit the offer is back only if the browser sends a
   new event. In the installed app the offer is gone.
2. A browser without the API (Firefox desktop on macOS/Linux, Safari): the guide of that browser opens;
   follow it to the end.
3. iPhone/iPad: Safari (Share → Add to Home Screen → Open as Web App), Chrome for iOS (its own Share →
   Add to Home Screen, or «copy address» → Safari), an in-app browser («Open in browser»). The icon
   opens the app.
4. Safari on macOS 14+: File → Add to Dock; the Dock icon opens the app.

**Icon follows the theme (AP2_PWA_ICONO_IPHONE, AP2_PWA_ICONOS_OTROS):**

1. On an iPhone with Home Screen appearance «Automatic», install in light mode. Close the app.
   Switch the system light → dark → light, photographing the Home Screen each time. Repeat starting
   in dark mode. Record iOS version and whether the background follows (white ↔ near-black) or stays.
2. Repeat with the adaptive SVG isolated (remove the `apple-touch-icon` link in a test build), since
   iOS may prefer `apple-touch-icon` over the manifest.
3. Android: check the maskable crop in the launcher, and the themed (monochrome) icon when the
   launcher offers it. Desktop (Windows, macOS, Linux): install once, switch the theme, record the
   Dock/taskbar/menu icon.

| Platform | Version | Installed in | Light → dark → light | Result |
| --- | --- | --- | --- | --- |
| iPhone | — | — | — | not verified |
| iPad | — | — | — | not verified |
| Android (launcher) | — | — | — | not verified |
| macOS / Windows / Linux | — | — | — | not verified |
