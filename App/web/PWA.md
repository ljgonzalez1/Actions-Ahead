# Installation, offline startup and reminders

The manifest uses `/` for its identity and startup URL. The service worker keeps the shell and its versioned modules together. It can serve a previously authorised account’s last snapshot from IndexedDB when the network is unavailable. Requests under `/api/` go to the API, including private attachments. Pending writes are reconciled only after the API confirms account access, device, compatibility, generation, revision and the six-hour server-time window. [Offline contract](../README.md#offline)

## Install the app

Select **Install** from Action Plan. The client calls a captured native prompt within the original click or tap. If the browser has no available prompt, the app opens its installation guide. The guide has a platform selector and localised steps. A browser may update its menu labels between versions.

| Environment | Manual path when the native dialog is unavailable | Acceptance evidence for this candidate |
| --- | --- | --- |
| Chrome on Android | More → Install or Add to Home screen → Install. | Device check pending. |
| Chrome and Edge on desktop | Use the install icon in the address bar or the install item in the browser menu. | Browser and system dialog check pending. |
| Firefox on Android | Use the browser’s install or Add to Home screen option when available. | Device check pending. |
| Firefox on Windows with web apps enabled | Use the web-app action in the address bar when offered. | Device check pending. |
| Safari on iPhone or iPad | Share → Add to Home Screen → keep Open as Web App enabled when offered → Add. | Physical iPhone and iPad check pending. |
| Another browser on iPhone or iPad | Use Add to Home Screen in Share when offered. The guide also provides the Safari route and a way to copy the URL. | Device check pending. |
| Safari on a compatible Mac | File or Share → Add to Dock → Add. | Mac check pending. |

[Chrome installation](https://support.google.com/chrome/answer/9658361) · [Edge installation](https://learn.microsoft.com/en-us/microsoft-edge/progressive-web-apps/ux#installing-a-pwa) · [Firefox for Android](https://support.mozilla.org/en-US/kb/use-web-apps-firefox-android) · [Firefox for Windows](https://support.mozilla.org/en-US/kb/web-apps-firefox-windows) · [Apple iPhone guide](https://support.apple.com/guide/iphone/iphea86e5236/ios) · [Apple Mac guide](https://support.apple.com/en-us/104996)

## Icon check on the same installation

The manifest serves the 192 px and 512 px PNGs, a maskable icon and a monochrome candidate. The app includes light and dark icon resources. The shipped Apple touch icon gives a fixed fallback. Use [the experimental SVG](public/icons/adaptive-test.svg) in a separately served test manifest to compare platform behaviour before selecting it for a release. [Web App Manifest](https://www.w3.org/TR/appmanifest/) · [Safari SVG icon support](https://webkit.org/blog/17333/webkit-features-in-safari-26-0/)

1. Record the build digest, OS, browser version, launcher and appearance settings.
2. Install through the browser, then close the installed PWA. For iPhone and iPad use Home Screen appearance Automatic.
3. Capture the same icon in light → dark → light. Repeat with a separate clean installation that starts in dark mode. Record whether the icon changes on the same installation.
4. Compare the fixed fallback, SVG and transparent candidates separately. Verify legibility, masks and that the icon opens the correct app.
5. On Android repeat with themed icons enabled where supported. On desktop distinguish the launcher, taskbar or Dock from the favicon and the in-app logo.

## Reminders with the app closed

In a secure context, enable reminders from Settings. A granted permission and a supported Push API allow the browser to subscribe. The server binds the endpoint to the signed-in account and this installation. Each due reminder is queued per device and occurrence. The worker verifies current plan state before attempting delivery and retries temporary provider failures within the reminder’s delivery window. The service worker checks the account and device scope before displaying a push. On click the app checks the plan and target UID again.

| Device check | What to record |
| --- | --- |
| iPhone or iPad from Home Screen | Enable from the installed app. Close it, let a scheduled reminder fall due and open the correct occurrence from the notification. Repeat after denying and revoking permission. |
| Android | Run with the browser closed and with the installed app closed. Move a scheduled occurrence, cancel another and record the resulting deliveries. |
| Desktop | Exercise each supported browser with the tab closed. Record any provider or system limitations for a quit browser. |
| Two devices | Subscribe both, disable one, and check that the other still receives a reminder. Repeat after signing out and after a subscription rotates. |

The device cases above remain open for this candidate. The automated test and device evidence are tracked separately in the [verification record](../V8_VERIFICATION.md). [Apple Web Push guidance](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/) · [Push API](https://developer.mozilla.org/en-US/docs/Web/API/Push_API)
