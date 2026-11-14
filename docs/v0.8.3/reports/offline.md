# Report · offline area (v0.8.3)

Branch `area/offline`. Contract for other areas and external clients: `docs/v0.8.3/contracts/offline.md`.
State at the end: `npm run typecheck` clean; `npm test` green — core 166, i18n 24, backend 177
(+29), app 171 (+93); baseline was 416. `npm audit` and `npm audit --omit=dev`: 0 vulnerabilities.

## Steps and request items

| ID / item | State | What was done |
| --- | --- | --- |
| AP2_OFFLINE_ABRIR + «Mantener el plan completo visible sin conexión» | Done (browser not verified) | After every confirmed change the whole confirmed state (document, progress, lines, tabs, files' references, head, session, settings, notes, epoch) is written to IndexedDB per account + plan + installation, grouped and atomic (previous copy kept on failure). The service worker installs the interface with the calendar, editors and every language, serves every navigation from its installed version, keeps step files and thumbnails. Offline the last account's copy opens with its view and pending changes; notes are shown read-only from the copy; each file says «kept on this device» or «not downloaded». Signing out hides and erases the copy (pending changes stay private). |
| AP2_OFFLINE_CONEXION | Done | `checkServer`: `/api/ping` and `/api/auth/me` in parallel with bounded waits; only the API's own JSON 401/403 is definitive; portal pages, redirects and proxy 401s are «captive»; gateway errors and timeouts are «unreachable». The connection monitor only counts a real 204 of the ping; reconnection confirms the session before anything is sent. |
| AP2_CARGA_RENDER | Done (timings not measured) | `orchestrateStart`: local read and server check in parallel with the Lottie; the first usable view (local copy or server) or an actionable error removes the splash (at most `splashExitMaxMs` after it); a late network answer and the watchdog never replace a copy on screen (the previous phone bug); a copy read after the watchdog still replaces the error. Causes: first-visit, evicted, corrupt, incompatible, unreachable, captive, denied, slow. |
| AP2_OFFLINE_COLA | Done | Step fields (`step.update` except the key) and every progress intent are checked locally and written to IndexedDB (op id, account, plan, device, targets, base revision + head + epoch, command version, order) before they show; the screen is the confirmed copy plus the projection of the queue, marked «Cambio local»; survives reloads; full device → `QueueError`, the form keeps the draft; the list of supported / connection-only actions is in the pending panel and the contract. |
| AP2_OFFLINE_SINCRONIZAR + six-hour rule | Done | Server anchor (HMAC token + `sync_anchors` row, server UTC time, account, device, plan, rev, epoch), refreshed every 60 s only while reconciled; frozen as episode start on loss of access or first queued command; authenticated `POST /api/sync/hello`; replay only if the server-verified `0 ≤ elapsed ≤ 21 600 s` and account, plan, device, epoch, versions match; otherwise review (download as draft, copy, apply on current version, discard). Connected changes first; one sender per scope (Web Locks or IndexedDB lease); same op id; receipts for lost answers; atomic removal + new copy; backoff. |
| AP2_OFFLINE_CONFLICTO | Done | Stops at the first conflict (409, deleted step, rules refusal, needs input / late confirmation), keeps it and the rest in order, shows base / local / server values and the reason, with «apply on the current version» (new approved command, `replaces` kept), «show the step» and «discard» (confirmed); survives reloads; the rest of the app stays usable. |
| AP2_DISPOSITIVO_UUID | Done | Installation UUID made once (IndexedDB + localStorage mirror); one device UUID v4 per account per installation; idempotent registration (`POST /api/devices`, PK uuid, concurrent registrations make one row); cleared storage = new device; list and removal. |
| AP2_DISPOSITIVO_AUTH | Done | The server resolves `X-Device-Id` on every request that carries it (403 another account, 409 unknown); renewed JWT keeps the UUID; authorization stays with the session. A UUID found to belong to another account (copied storage) is replaced once. |
| AP2_VISTA_DISPOSITIVO | Partial | Versioned per account + plan + device record (`device_prefs`, optimistic versions, merge between tabs), typed client API `getDevicePref` / `setDevicePref` / `setDevicePrefEntry` / `useDevicePref`; open tab, main view and side bar now per device (the tab was an account preference in the previous version); fallback to the main tab when the open one disappears (locally, on sync and on delete). Not wired by me: diagram camera (`camera`) and the calendar's mode/cursor (`calendarMode` is still an account preference) — storage contract ready for their owners. |
| AP2_TABLERO_MOVIL_MEMORIA | Partial | Storage contract (`board[tabKey] = { filter, lane }`, `kanban[tabKey] = { column }`) and the board's filter remembered per plan tab and device; restoring the column in view on phones (`lane`) is left to the views owner. |
| AP2_SYNC_CONTENIDO | Done | Content keeps flowing through the existing change log (monotonic `seq`); view preferences never enter it (tested: saving them does not move `seq`/`rev`); a tab deleted elsewhere triggers this device's fallback only. Confirmed changes are applied to the confirmed copy, never mixed with local ones. |
| AP2_DISPOSITIVOS_QA | Partial | Automated with PGlite and the fake browser: two devices with different views, renewal of the session with the same UUID, foreign UUID refused, account isolation, offline changes and conflicts. Not run in real browsers: the Playwright scenario is described in the contract (§9) for the infra engineer. |
| AP2_PWA_MANIFEST (SW side) | Done | Manifest `id`/`start_url`/`scope` stay `/`; the SW serves `/`, `/?view=…` and `/shr/…` offline from the installed interface. |
| «Actualizar el plan al recuperar la conexión» | Done | `refreshAfterReconnect`: from a local copy, the connected start (the server's plan replaces the copy when loaded; failure keeps the copy); from a connected session, sync + device preferences + queue; then the site version check (installs only when nothing would be interrupted). |
| «Permitir volver a intentar una edición fallida» | Done | Failed edits, tab changes, line folding and progress show «Volver a intentar» (snack; editors also get `result.retry`); the same change sent again first asks `GET /api/ops/:id`: applied → its answer, unknown → same id, abandoned → new id on the same base. Never applied twice (tested). |

## Tests added

- `src/backend/test/offline.test.ts` — 29 (devices, ownership, renewal, device preferences, anchor at 5 h 59 min 59 s / 6 h / 6 h + 1 s / future / forged / foreign / other epoch, epoch guard, receipts, two senders, conflicts, deleted step, account deletion, `touchedBy` equal in core and API).
- `src/app/test/offline-replay.test.ts` — 22 (section 3 table end to end against a fake API: queue before showing, quota, connection-only actions, reload, six-hour edges, missing anchor, other epoch, altered phone clock, frozen episode, same step twice, progress twice, lost answer after commit, two tabs, connected op first, conflicts and resolution, another account's queue).
- `src/app/test/offline-start.test.ts` — 19 (network classification incl. captive portal and slow server; start race: airplane mode, late failure, watchdog, other account, sign in, plan download failure, first visit, causes).
- `src/app/test/offline-rules.test.ts` — 26 (six-hour boundaries, every hello check, edit and progress bases, supported actions).
- `src/app/test/offline-storage.test.ts` — 14 (IndexedDB via fake-indexeddb: atomic replacement, FIFO, duplicates, limit, atomic commit, account wipe, leases, start states).
- `src/app/test/offline-device.test.ts` — 12 (UUID format and stability, per account, re-registration, view preferences offline/online/merge, board memory, tab fallback, retry with receipt).

## Configuration, variables, endpoints

- No new `.env` variable. Tunables: `src/shared/config/src/offline.ts` (`AUTO_REPLAY_MAX_S` = 21 600 s, `OFFLINE_SYNC`, `DEVICES`). Boot waits 5.2 s / 10.4 s / 26 s are ×1.3 of the previous equivalents (infra may align them).
- New tables (`schema.ts`): `devices`, `device_prefs`, `sync_anchors`.
- New endpoints: `POST/GET /api/devices`, `DELETE /api/devices/:uuid`, `GET/PUT /api/devices/:uuid/prefs/:planUid`, `POST /api/sync/hello`. New headers: `X-Device-Id`, `X-Sync-Epoch` (CORS allowed). New error codes: `epoch-mismatch`, `device-forbidden`, `device-unknown`, `device-limit`, `device-prefs-conflict` (five locales).
- Dev dependency `fake-indexeddb@6.2.6` (app, pinned, Apache-2.0, no dependencies): runs the real IndexedDB code of the vault in node; not shipped.

## Integration points / edits outside the area (minimal)

- Backend: `http/app.ts` (CORS headers, `installSyncGuards`, routes), `http/context.ts`, `wiring.ts`, `db/schema.ts`, `services/plans.ts` (account deletion removes the three new tables).
- Core: `api.ts` (error codes), `package.json` export `@plan/core/offline`, new `src/offline/*`. i18n: the five locale files (error texts), `messages/areas/offline.ts`.
- App: `account.ts` (`openTab` → device preference), `ui.ts` (`setView`/`setSidebar`), `progress.ts` (`submitIntent` + retry), `notes.ts` (copy fallback), `types.ts` (`OfflineState`), `views/board/BoardView.tsx`, `views/sheet/NodeSheet.tsx` (`LocalMark`), `views/attachments/AttachmentList.tsx` (`FileAvailability`). `errors.ts` `startBootWatchdog` was no longer called (the start has its own) and was removed with the dead code.
- Backup engineer: `rotateSyncEpoch` inside the restore makes every older anchor and queued command go to review; writes with the old epoch get 409 before running.
- Infra: Playwright scenario and DOM markers in the contract §9.
- Core/API: a reused op id with a different body is only refused when the route differs (body hash not checked) — `AP2_API_CONTRATO` owner.

## Known limitations and not verified

- Not verified on real browsers or devices: service worker install/update, Cache Storage, real IndexedDB quotas and eviction, iOS Home Screen storage, the splash timings with and without cache, reduced motion.
- Progress made offline gets the server's time when replayed (its `doneAt` is not the offline moment).
- The epoch guard reads the epoch just before the write transaction (a restore starting in that instant is not covered by it; revisions still protect).
- Each replayed command rewrites the whole copy (fine for usual plans; slow for plans near a million steps).
- The service worker now opens pages from the installed version (cache-first shell); after a deploy the first load shows the previous version until the new one installs and the page allows the reload (the previous version was network-first).
- A command can be discarded in the short moment before the sender marks it «sending»; the server would still apply it once.
- An account at the 200-device limit cannot register a new installation: its queue waits until a device is removed.
