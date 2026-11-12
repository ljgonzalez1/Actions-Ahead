# v0.8.1 report · flows (AI flow, YAML, shares, notes, appearance, install, landing)

Branch `area/flows`. State at the end: `npm run typecheck` clean; `npm test` green — core 376, i18n 86,
backend 365, app 464 (baseline 357: +107 in `app/test/flows/`). `npm audit` and `npm audit --omit=dev`:
0 vulnerabilities. Everything below was checked with Vitest (node and jsdom); **nothing was run in a
real browser, on a phone or against the real API** (no Docker by brief): see «Not verified».

## Owner's request items

| Item | State | What was done |
| --- | --- | --- |
| One global AI flow from a robot button in the sidebar; replace or edit; duplicates removed | Done | Robot button «AI assistant» in the rail (`Sidebar.tsx`, also in the phone drawer) → `AiFlowDialog` (`{ kind: 'ai' }`): 1 Choose (edit the current plan / replace it / create one when empty, with the replace warning), 2 Ask (request box with draft and suggestion placeholder, optional structure box C.2 for an edit, ONE DOCX download), 3 Upload the answer (the importer, sent as `source=assistant`). Removed: «Modify/Replace via AI or YAML», «Document for an assistant», «Upload YAML», «Download YAML» from the Add menu and the account menu, and the AI rows of Settings; the previous version `RoutesDialog`, `AssistantDialog`, `YamlFilesDialog`, `UploadDialog` and the `chooseYaml/previewYaml/applyYaml/assistantDoc` controllers are gone. The empty-plan screen keeps a button that opens the **same** flow on «create» (contextual onboarding, not a second flow). |
| Options: one complete YAML download | Done | Settings → Plan: «Download the plan (YAML)» → `GET /api/plan/yaml?stamp=` (one file, any size, `plan.YYYY-MM-DD_HH.MM.yaml` in the device's time) and «Download a private copy (YAML)» (`private=1`). |
| Options: direct YAML upload with validation and preview | Done | Settings → Plan → «Upload a YAML file» (also Ctrl+Shift+E) → `YamlImportDialog`: route chosen inside (update / replace / load when empty), files or pasted text, preview before anything changes, independent of the AI flow and of the download. |
| Shares list: active, expired, revoked with history; copy and revoke | Done | `ShareDialog` history: filters All/Active/Expired/Revoked with counts, status chip with icon + text, revoked/expired dates, the server's `url` (or the site fallback), copy (inactive links say they no longer open), revoke with an in-row confirmation; nothing is deleted (the previous version «Delete from the list» removed). Logic in `app/sharesList.ts`. |
| Notes: archive and restore keeping text and identity | Done | NotesSection tabs Notes / Archived; «Archive note» saves unsaved text first (not archived if that fails), snack with Undo; archived notes read-only with «Restore». `notes.ts`: `loadArchivedNotes`, `archiveNote`, `restoreNote`. |
| Keep the previous version's replace safeguards | Done | Replacing a plan with content: warning + checkbox + second confirmation (nested dialog); empty plan: none; the server re-checks. |
| One DOCX per operation | Done (UI) | One download per flow through `POST /api/docs/assistant` `{ mode, request, structure?, locale, stamp }` (docx area's endpoint). |

## Spec steps

| ID | State | Notes |
| --- | --- | --- |
| AP2_SUBIDA_SALIR | Done | `useFlowExit` + `createExitGuard` (`importer.ts`): close button, Cancel, Escape, outside tap and «back» (new `registerBackHandler` in `leave.ts`) all ask «Leave without sending?», even empty; one question per attempt; «Stay» returns the focus where it was and keeps everything; a completed import closes its own flow. Closing is blocked while a preview/apply is being sent. |
| AP2_CAMBIOS_EXTENDER | Done | Compact list (8) + «View all N changes»: a virtualised `listbox` with total, counters by kind, First/Last, Home/End/PageUp/PageDown/arrows, `aria-setsize/posinset`, compact rows on phones. With the server's manifest (`preview.manifest`) the list is one row per element (by uid) read by pages from `GET /api/plan/upload/changes` (`createPagedList`); without it, the summary grouped by `params.uid`. Contracting keeps the total. |
| AP2_YAML_ERROR_MODAL | Done | Problems stay inside the import dialog (`IssuePanel`), never an error dialog that closes it; «View» / «View more» are `type=button` navigation; «View» shows file · line · column and the lines around it read from the local file (also of another part); files, text and the list survive; checking again sends the same File objects. |
| AP2_DOC_GUARDAR_YAML | Done (UI) | `SaveYamlGuide` next to files/paste: downloadable file as is, text → Notepad/TextEdit plain text, only the YAML without ``` fences, `tasks.yaml` UTF-8, `.yaml.txt` accepted, parts attached together, examples of names, a small example file. Pasted text runs through core `cleanText` (fences, invisible characters…) and the person is told what was fixed. |
| AP2_YAML_TXT, AP2_IMPORTACION_QA (UI) | Done | Picker accepts `.yaml/.yml/.txt`; `normalizeYamlFileName` shows `tasks.yaml (was tasks.yaml.txt)`; a plain `.txt`, an empty file, a name colliding after normalising (also with files already attached) and a delivery over 67,108,864 bytes are refused with the reason while the other files stay; part names checked with `orderParts` before sending. |
| AP2_ACTUALIZAR_SIN_BORRAR (UI) | Done | Explicit deletions of the preview listed with consequences (steps of a line, moved content, detached references); Apply stays disabled until «Yes, delete these N elements» is ticked; the apply carries every deleted uid (`deletions`). |
| AP2_DOCX_VALIDAR_CAMBIOS (UI) | Done | The AI flow uploads with `source=assistant`; the apply sends `approve = manifest.digest` (what was shown); `proposal-changed`, `upload-token`, `plan-conflict` → «the plan changed: check again» with the same files. |
| AP2_DOC_BORRADORES (UI) | Done | `drafts.ts`: debounced save per account + flow (+ plan for edits) through `PUT /api/drafts/:flow` (X-Op-Id), copy of this device in localStorage until confirmed, states pending/saving/saved/local/conflict/error, restore on open (local copy first, then server), a late answer never replaces newer text, 409 `draft-conflict` or both-changed → both versions shown, the person chooses; resent on `online`. The optional structure box keeps a device-only draft (the server keeps one text per flow). |
| AP2_DOC_SUGERENCIAS (UI) | Done | `pickSuggestion` (injectable random) over `m.areas.docx.suggestions[flow]` (docx area's 20 + 20 per language; until merged, the previous version's example) as the placeholder only; never in the draft nor in the request (tested with the network calls). |
| AP2_APARIENCIA_ICONOS | Done | `AppearancePicker`: computer / sun / moon radio group (one tab stop, arrows choose and move focus, «Selected» + check, not colour alone), applied and kept at once, live system following in device mode (existing `watchSystemTheme`), first paint by the existing `theme-init.js`. |
| AP2_IDIOMAS_TRES | Done (checked) | Selector unchanged (configured on main): Español/Spain, English/United Kingdom, Português/Portugal, Français/France, «Other languages» in English → en_US; tests of entries, flags, current mark, persistence (saved locale wins) and fallback. |
| AP2_UI_IDIOMAS | Partial | `localeLayout()` applied as `--locale-label-scale` / `--locale-letter-spacing` on every language change, used by buttons, chips and rail/bottom labels. Visual check of long texts in five languages not done (no browser). |
| AP2_UI_PANTALLAS | Partial | `viewport.ts`: `--vvh`, `--kb`, `data-kb`, `data-orientation`, `data-standalone`; dialogs fit above the iOS keyboard, bottom bar hidden behind it, landscape safe areas in dialogs; landing respects safe areas. The existing layout already used dvh and `env(safe-area-inset-*)`. Not checked on devices. |
| AP2_PORTADA | Partial | Landing page under the sign-in: six plain-language sections (map, steps, views, assistant, devices, privacy) and a final call to action; access bar sticky on top with «Sign in» / «Request an account» (shown once the card leaves the view on computers, always top right on phones), skip link, scroll cue. **Illustrations are accessible drawings built with the app's shapes and colours, not screenshots of a demo account** (rendering the app needs the API; no Playwright script was produced). |
| AP2_ADMIN_SIN_TUTORIAL | Done (services area) | Already covered by `lib/firstSteps.ts` (services); nothing changed here. |
| AP2_PWA_PROMPT | Done | `createInstallController` + `install()` (pwa.ts): event kept from boot, `prompt()` synchronously in the gesture, each event once, accepted/dismissed/unavailable/error/installed paths, offer hidden in the installed app (`appinstalled`, display-mode, `navigator.standalone`). |
| AP2_PWA_GUIA_NAVEGADORES, AP2_PWA_GUIA_APPLE | Done (not verified on devices) | `installGuide.ts` + `InstallDialog`: 11 localized guides with locally drawn pictures, picker when unsure, copy-address for iOS other browsers / in-app / others, «Install now» if an event arrives meanwhile. |
| AP2_PWA_ICONOS_RECURSOS | Done | `pwaIcons.ts` (one master vector) + `scripts/icons.mjs` (sharp, no browser): light, dark, fixed-contrast, maskable 192/512, monochrome, apple-touch-icon 180 per style, adaptive SVG, favicons; manifest updated; `glass/` removed. |
| AP2_PWA_ICONO_IPHONE, AP2_PWA_ICONOS_OTROS | Partial | Resources and selection mechanism ready (server swaps light/dark manifest icons by client hint; `apple-touch-icon` switched by theme-init); the real home-screen light → dark → light checks are **not verified**: protocol in `docs/pwa.md`. |
| AP2_PWA_QA | Partial | Automated part done (controller, guides, icons, manifest); device part is a documented protocol, not run. |
| AP2_PUSH_INVESTIGAR | Done (documentation) | `docs/push.md`: requirements and a support matrix from vendor documentation, every row «not verified». |
| AP2_PUSH_SUSCRIPCION (UI) | Done | Settings → Notifications: states on/off/denied/needs-install/unsupported, explicit button (permission asked only from it), where to change it per platform, test and turn off (unsubscribe + server removal); subscription reconciled on start. |
| AP2_PUSH_COMPROBAR | Not done (by design) | Protocol in `docs/push.md`; needs real devices. |

## Tests added (107, `src/app/test/flows/`)

`importer.test.ts` 22 (names, collisions, bytes at/over the limit, parts, pasted fences, grouping by uid,
virtual window reaching the last of 25,000 rows, keyboard, exit guard per trigger, paged list) ·
`importSession.test.ts` 12 (order of parts, refused preview keeps files/text/issues, «View» on part 2,
«View more», confirmations and deletions by uid, approved manifest, stale/proposal-changed re-check) ·
`drafts.test.ts` 11 (debounce, late answer, offline local copy, refused text, restore, local newer,
conflict both ways, keys by account/flow/plan, typing while loading) · `importDialogs.test.ts` 13 jsdom
(14: leave guard with close/Cancel/Escape/outside/back on an empty dialog, one question per attempt, focus
back, completed import closes; `.yaml.txt` shown normalised; in-modal error navigation; deletions;
«View all» 3,000 changes; paged manifest of 12,000; suggestion never sent; an error code without a sentence in this build falls back to the generic one) · `pwa.test.ts` 22 (fake
event that throws outside the gesture, each event once, every outcome, installed, 14 user agents →
guide, steps per locale, guide dialog) · `panels.test.ts` 13 (share states, filters, copy, revoke in
the row, load failure; notes archive/restore/save-first; appearance radio group and live system
theme; push states; suggestion picker; language selector) · `icons.test.ts` 7 · `screens.test.ts` 3 ·
`landing.test.ts` 3. Existing tests were not changed (none relied on the removed the previous version dialogs).

## Configuration, endpoints, dependencies

- No new `.env` variable. New tunables `shared/config/src/flows.ts`: `ASSISTANT_FLOW` (draft debounce
  1.2 s, retry 8 s, request 1,000,000 / structure 500,000 characters), `YAML_IMPORT` (compact 8 rows, row
  48 px, issues 8 + 40, pasted name `tasks.yaml`).
- No server endpoint added. Called (server and docx areas): `GET /api/plan/yaml`, `POST
  /api/plan/upload/preview` (multipart), `GET /api/plan/upload/changes`, `POST /api/plan/upload/apply`,
  `GET|PUT /api/drafts/:flow`, `GET /api/shares`, `POST /api/shares/:id/revoke`, `GET
  /api/notes?archived=1`, `POST /api/notes/:uid/archive|restore`, `POST /api/docs/assistant`.
  Client: `app/flowsApi.ts` (kept apart from `api.ts`).
- New dev dependency: `jsdom@29.1.1` (exact) for component tests, opted in per file with
  `// @vitest-environment jsdom` (31.x requires Node ≥ 24.15; this machine runs 24.13). Not shipped.
  `scripts/icons.mjs` uses `sharp` already present for the backend.

## Edits outside the area (minimal)

`app/leave.ts` (`registerBackHandler`), `app/types.ts` (dialog kinds `ai`, `yamlImport`, `install.reason`;
`routes/assistant/yamlFiles/upload` removed), `app/commands.ts` (Ctrl+Shift+E opens the direct upload),
`views/shell/UserApp.tsx` (empty-plan buttons open the new dialogs), `shared/config/src/index.ts`
(export), `app/package.json` + lock (jsdom).

## Integration points

- **Server:** the client follows area/server's routes as committed (preview `route`+`intent`,
  `source=assistant`; apply `{ token, confirmations, deletions, approve, route }`; changes paged by
  1,000; drafts and notes with X-Op-Id). `server-api.md` on main still says apply = `{ token,
  confirmations }`; the shared types in area/server match the client. `UploadPreview` in `flowsApi.ts`
  is `UploadPreviewResponse & { deletions?, manifest?, rev?, expiresAt? }`, structurally identical to
  the server's additions (no conflict at merge; the intersection can be dropped afterwards).
- **Push:** the subscription is sent as before `{ endpoint, keys }` without the device UUID; if the server
  ties it to the device, it reads `X-Device-Id` or extends the body (not sent from here).
- **docx:** `suggestionsOf()` reads `m.areas.docx.suggestions.create|update` dynamically (present in
  area/docx), so nothing changes at merge; the docx area's `pickSuggestion` is equivalent to this one.
- **views / editor:** `Sidebar.tsx` gained one rail entry (AI); `SettingsSection.tsx` was reworked in
  the appearance, notifications, plan and apps folders only.

## Confirmed by the other areas (replies received)

- **server:** the final contract matches the client (multipart `file`/`text`/`route`/`source`; apply
  `{ token, confirmations?, deletions?, approve? }`; `deletions` also lists elements a full same-plan
  file leaves out; manifest inline up to 20,000 and paged by ≤ 5,000; token valid 30 min; drafts PUT
  is an OP route with a 1,000,000-character cap (the whole request); shares `status` always present, `url` null without
  PUBLIC_APP_URL (the site builds it); notes archive/restore OP, idempotent; `?stamp=` for the name).
- **docx:** body `{ mode, request, structure? (edit only), stamp?, locale? }`, limits 1,000,000 / 500,000;
  new recoverable `503 docs-timeout`. Error sentences in this area go through `errorSentence()`
  (`views/dialogs/errorSentence.ts`): a code added by another branch (`docs-timeout`,
  `delete-unconfirmed`, `proposal-changed`, `draft-conflict`) shows the generic sentence until the
  merge brings its text, instead of breaking the dialog.
- **views:** one search button added in `TopBar.tsx` on their branch (this branch did not touch
  TopBar): keep it at merge. **editor:** `<EditorModeSetting />` goes as the last child of the
  `appearance` folder in `SettingsSection.tsx`, whose structure this branch kept (picker, sizes,
  celebration toggle, motion hint).

## Known limitations and not verified

- Not verified: any real browser, phone or tablet, iOS/Android home screens, install windows and menu
  names of each browser, real push delivery, screen readers, the landing layout at 375×667 / 360×640 /
  1366×587, long texts of the five languages in place, the server's real answers (all mocked from its
  committed code).
- Landing illustrations are drawings, not screenshots of a demo account.
- jsdom does not fire `popstate` for some quiet `history.back()` calls: the back-navigation test sends
  the event until the dialog answers (documented in the test); the behaviour in browsers relies on
  `leave.ts` as before.
- The structure box (C.2) of an edit is drafted on this device only.
