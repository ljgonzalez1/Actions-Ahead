# Notifications with the app closed (AP2_PUSH_INVESTIGAR, AP2_PUSH_SUSCRIPCION, AP2_PUSH_COMPROBAR)

Action Plan sends reminders 48, 24, 12, 6 and 3 hours before important dates. With **Web Push** they
arrive even when the app is closed; without it, **local reminders** show only while the app is open.
This page is the support matrix used by the app to decide what to offer, the behaviour of the
control in Settings → Notifications, and the protocol to verify it on real devices.

> **Status:** the matrix below is compiled from the platform documentation (MDN, WebKit, Chrome,
> Mozilla), not from tests on devices. Every row of the «Observed» column is **not verified** until
> the protocol at the end is run on that device and the result is written here.

## What Web Push needs

| Requirement | Why |
| --- | --- |
| HTTPS (or `localhost`) | Service workers and the Push API exist only in secure contexts |
| A registered service worker (`/sw.js`) | It receives the `push` event and shows the notification while no page is open |
| `PushManager` + `Notification` in `window` | `pushSupported()` in `src/app/src/app/push.ts` |
| The person's permission, asked **from an explicit tap** | Browsers ignore or penalise permission prompts without a user gesture; the app asks only from «Turn on notifications» |
| VAPID keys on the server | Generated and stored by the API when `.env` leaves them empty |
| On iPhone and iPad: the app **added to the Home Screen** (iOS/iPadOS 16.4+) | Safari tabs and other iOS browsers have no Web Push |

## Support matrix

| Platform | Browser / mode | Push with app closed | Permission prompt | Notes | Observed |
| --- | --- | --- | --- | --- | --- |
| Android 8+ | Chrome, Edge, Samsung Internet, Firefox | Yes (browser may be closed; the OS delivers) | From a tap | Battery savers may delay delivery | not verified |
| Android | Installed app (Chrome/Edge) | Yes | From a tap | Notification channel belongs to the browser or to the installed app | not verified |
| Windows / Linux / ChromeOS | Chrome, Edge | Only while the browser process runs (background mode on Windows keeps it) | From a tap; quiet UI may hide it | — | not verified |
| macOS 13+ | Safari 16+ | Yes, also for the app added to the Dock (Sonoma 14+) | From a tap | System Settings → Notifications per site/app | not verified |
| macOS / Windows | Firefox | While Firefox runs | From a tap (Firefox blocks prompts without one) | — | not verified |
| iOS / iPadOS 16.4+ | App added to the Home Screen | Yes | From a tap inside the installed app | The control says «Install the app to get notifications» elsewhere | not verified |
| iOS / iPadOS | Safari tab, Chrome/Firefox/Edge for iOS, in-app browsers | No | — | The control shows `needs-install` and opens the install guide | not verified |
| Any | In-app browsers (social networks) | No | — | The install guide offers «Open in browser» | not verified |

## What the control shows (Settings → Notifications)

`readPushStatus()` (`src/app/src/app/push.ts`) maps the device to one of five states; the permission
is read again on every render (it can change in the system meanwhile):

| State | Meaning | Action offered |
| --- | --- | --- |
| `on` | Permission granted and this device subscribed | «Send a test», «Turn off» (unsubscribes in the browser and removes the destination on the server) |
| `off` | Not asked yet, or allowed but not subscribed | «Turn on notifications» (asks the permission from this tap, subscribes, registers the subscription) |
| `denied` | The permission was refused | Where to change it, for the detected platform (`pushHelpPlace`): iOS Settings, Android app settings, the site settings of Chrome / Edge / Firefox, Safari → Settings → Websites |
| `needs-install` | iPhone/iPad outside the Home Screen app | «Install the app» (the install guide) |
| `unsupported` | No Push API | Local reminders still work while the app is open |

On every start `refreshPushState()` reconciles the subscription: a subscription revoked or rotated
by the browser (or a permission removed in the system) turns the state off, and a live one is sent
again to the server (the registration is idempotent), so the account keeps this device's current
destination. The server side (one subscription per account + device, removal on 404/410, retries,
deduplication by occurrence) belongs to the server area.

## Verification protocol (AP2_PUSH_COMPROBAR) — not run in this environment

For each row of the matrix, on a real device, write system, browser, version and the result here:

1. Open the app over HTTPS, sign in, go to Settings → Notifications. Check the state shown.
2. Tap «Turn on notifications». Accept the prompt. Expect `on` and a test notification.
3. Create a step due in 3 h 05 min. Close the app (and the browser where possible). Expect the
   reminder within the scheduled minute; tap it: the app opens on that step.
4. Move the step's date before it is due: the old reminder must not arrive; the new one must.
5. Cancel the step: no reminder.
6. Revoke the permission in the system settings; reopen the app: expect `denied` with the path to
   change it; the server must stop sending to that destination (410 from the push service).
7. Turn notifications off from the app: no more reminders on this device; another device of the same
   account keeps receiving them.
8. Airplane mode for an hour across a due time, then reconnect: the reminder arrives once (no
   duplicate).
9. iPhone/iPad: repeat 1–3 in Safari (expect `needs-install`), then from the Home Screen app.
