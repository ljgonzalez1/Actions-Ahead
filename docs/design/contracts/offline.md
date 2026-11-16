# Offline, devices and reconciliation — contract (this version)

Area: **offline** (`REQ_OFFLINE_OPEN`, `REQ_OFFLINE_CONNECTION`, `REQ_LOAD_RENDER`, `REQ_OFFLINE_QUEUE`,
`REQ_OFFLINE_SYNC`, `REQ_OFFLINE_CONFLICT`, `REQ_DEVICE_UUID`, `REQ_DEVICE_AUTH`,
`REQ_VIEW_DEVICE`, `REQ_BOARD_MOBILE_MEMORY`, `REQ_SYNC_CONTENT`, `REQ_DEVICES_QA`,
`REQ_PWA_MANIFEST` service-worker side) and the owner's items «Mantener el plan completo visible sin
conexión», «Actualizar el plan al recuperar la conexión», «Permitir volver a intentar una edición
fallida».

This document is the interface other areas and external clients use. Code: `src/app/src/app/offline/*`,
`src/app/src/app/device.ts`, `src/shared/core/src/offline/*` (`@plan/core/offline`),
`src/shared/config/src/offline.ts`, `src/backend/src/services/{devices,syncAnchor}.ts`,
`src/backend/src/http/routes/{devices,sync}.ts`.

## 1. Scopes and identities

| Scope | What isolates it |
| --- | --- |
| Origin | The browser (IndexedDB, Cache Storage and localStorage are per origin) |
| Installation / browser profile | Its own storage: the installed iOS app and Safari, or two Chrome profiles, are two installations. `meta.installation` holds a random UUID made once |
| Account | Every record is keyed by the account uid; another account on the same profile never reads it |
| Plan | Every record is keyed by account + plan uid |
| Device | One **device UUID per account per installation** (`crypto.randomUUID()`, v4, lowercase; a fallback builds the same format without a secure context). It is not a plan uid (64 alphanumerics) nor a token id |

The device UUID is registered with `POST /api/devices` (idempotent). The server stores it with its
owner (`devices.uuid` is the primary key: it never changes owner). Every request that carries
`X-Device-Id` is resolved and checked against the session's account (403 `device-forbidden` for
another account's UUID, 409 `device-unknown` when never registered). A renewed JWT keeps the UUID
because the UUID lives in the client; the token and its id are never the device identity. Clearing
the site's data or reinstalling makes a new installation and a new device (the old one can be removed
with `DELETE /api/devices/:uuid`). The UUID of an account is made once even when it is asked for
several times at once (the start registers the device while it opens the queue): the queue always
carries the registered UUID, so the hello never answers 409 `device-unknown` in a loop.

## 2. Per-device view preferences (for other engineers)

The view of each device for each plan lives in its own versioned record (account + plan + device),
never in the plan, never in the change log, never broadcast as navigation. Use it from
`src/app/src/app/device.ts`:

```ts
import { getDevicePref, setDevicePref, setDevicePrefEntry, useDevicePref, tabKeyOf } from '../app/device.ts';

getDevicePref('view');                                   // 'diagram' | 'kanban' | 'board' | 'calendar'
setDevicePref('calendar', { mode: 'week', cursor: '2026-11-09' });
const board = useDevicePref('board');                    // React hook (re-renders on change)
setDevicePrefEntry('board', openTabUid, { filter: 'done', lane: laneUid });   // one entry of a per-tab map
setDevicePrefEntry('camera', openTabUid, { k: 0.8, x: 10, y: -40 });
tabKeyOf(null);                                          // 'main' (the main tab's key in the maps)
```

`setDevicePref` checks the value with the same function the API uses (`checkDevicePref`), returns
`false` and changes nothing when it is invalid, applies it at once, keeps it in IndexedDB and sends it
to the server (grouped, `OFFLINE_SYNC.devicePrefsDebounceMs`). Offline it stays «dirty» and is sent on
reconnection; a newer record saved by another tab of the same device is merged (its values plus the
keys changed here).

| Key | Type | Notes |
| --- | --- | --- |
| `tab` | uid \| null | Open tab of the plan; mirrored into `state.prefs.tab` (the existing views read it). A tab that disappears falls back to the main tab on this device only (`ensureDeviceTab`) |
| `view` | `'diagram' \| 'kanban' \| 'board' \| 'calendar'` (`DEVICE_VIEWS`, the order of the side bar) | Mirrored into `state.device.view` |
| `camera` | `Record<tabKey, { k, x, y }>` | Diagram zoom and position per plan tab (storage contract; the diagram may adopt it) |
| `board` | `Record<tabKey, { filter?, lane? }>` | The board by line per plan tab (`BoardView` uses `filter`; `lane`: the column in view on phones) |
| `kanban` | `Record<tabKey, { column? }>` | The Kanban per plan tab: the column in view on phones (`todo`, `doing`, `done`, `closed`) |
| `calendar` | `{ mode?, cursor?: 'YYYY-MM-DD', rangeDays? }` | Storage contract for the calendar (cursor, range, mode) |
| `editorMode`, `lineOrder`, `section` | short token \| null | `^[a-z][a-zA-Z0-9-]{0,31}$` |
| `sidebarOpen` | boolean \| null | Mirrored into `state.device.sidebarOpen` |

Adding a key: extend `DevicePrefs`, `DEVICE_PREFS_DEFAULT` and `CHECKS` in
`src/shared/core/src/offline/devicePrefs.ts` (the server and the client pick it up). Records over
`OFFLINE_SYNC.devicePrefsMaxBytes` (64 KiB) are refused. `openTab()` (account.ts) and `setView()` /
`setSidebar()` (ui.ts) already go through it. Integration points left to their owners: the calendar
may read/write `calendar` (today `calendarMode` is still an account preference), the diagram may
restore `camera`, the board on phones may restore `lane`.

## 3. What can be done offline

Supported (checked with the cached plan by the same engine as the server, queued, drawn as local):

- editing the fields of an existing step (`step.update`, except the key `id`);
- every progress intent of a step: toggle, check (with a value), uncheck, choose, value, accept a failure, tick a checklist item.

Needs the connection (refused offline with `needsConnection()`; the form keeps what was typed):
creating, moving or deleting steps and lines, renaming keys, line fields, tabs, files, YAML
upload/download, the document for an assistant, shared links, notes (they are shown read-only from
the copy), account and administration.

Other areas that add an offline-capable action: extend `offlineEditSupport` (core) and make sure the
server can check every precondition of the command on replay.

Client API (`src/app/src/app/offline/commands.ts`):

```ts
submitEdit(ops, { size })      // { kind: 'sent', value: EditResponse } | { kind: 'queued', entry }
submitIntent({ version, intent })
knownOffline()                 // the app knows it is offline (copy on screen, monitor, browser)
isNeedsConnection(error)       // the change needs the server
getState().offline.localUids   // the steps with changes saved only here (<LocalMark uid>)
```

`editRequest`/`applyEdit` (edits.ts / editing.ts) and `runIntent` (progress.ts) already use them; an
editor gets `{ ok: true, queued: true }` for a change saved offline and `{ ok: false, retry }` for a
failure that can be tried again.

## 4. HTTP API

All routes need a session (cookie or `Authorization: Bearer`), role `user`. Errors use the common
shape `{ error: { code, message, params? } }`.

| Method and path | Body | Answer |
| --- | --- | --- |
| `POST /api/devices` | `{ uuid, label?, platform? }` | `{ device, created, epoch }`; 403 `device-forbidden`, 409 `device-limit` (200 per account) |
| `GET /api/devices` | — | `{ devices: DeviceInfo[] }` (this account only) |
| `DELETE /api/devices/:uuid` | — | 204; its preferences and anchors go too |
| `GET /api/devices/:uuid/prefs/:planUid` | — | `{ prefs: { version, data, updatedAt } }` (version 0 = defaults) |
| `PUT /api/devices/:uuid/prefs/:planUid` | `{ version, data }` | `{ prefs }` with version + 1; 409 `device-prefs-conflict` when `version` is not the stored one |
| `POST /api/sync/hello` | `{ device, plan, anchor, commandVersion, formatVersion, pending }` | `SyncHelloResponse` (below) |

Headers checked by `installSyncGuards` (root preHandler, after the session):

- `X-Device-Id: <uuid>` on any request: resolved and checked (403 / 409 as above, 400 when malformed).
- `X-Sync-Epoch: <32 hex>` on routes of changes (`config.op`): another epoch → 409 `epoch-mismatch`
  **before** the change is registered or run (no op row, no write).

`SyncHelloResponse`: `serverTime`/`serverTimeMs` (UTC, the server's clock), `epoch`, `account`,
`plan { uid, rev, seq, hash }`, `device`, `compatible { commandVersions: [1], formatVersion: "the version of the app", ready }`,
`anchor { verdict, elapsedMs, confirmedAt }` and `next` (a new anchor for now). The client keeps `next`
only when its queue is empty (reconciled).

Queued commands are replayed through the ordinary routes of changes, `POST /api/plan/edit` and
`POST /api/state/intent`, each with its own `X-Op-Id`, `X-Device-Id` and `X-Sync-Epoch`. A lost answer
is recovered with `GET /api/ops/:id` (receipt: `done` with the kept answer, `applied`, `failed`,
`running`, `abandoned`, or 404 `op-unknown` when it never arrived). Sending the same id again never
applies it twice (`X-Op-Replay: 1`). A command given up (`abandoned`) was never applied and is sent
again with a new id. Results are kept `OPS.keepMs` (24 h), well past the six hours.

External client, reproducible (the gateway key and host as deployed):

```sh
curl -sS -b cookies -c cookies -H 'Content-Type: application/json' -X POST https://<host>/api/auth/login -d '{"username":"ana","password":"…"}'
curl -sS -b cookies -H 'Content-Type: application/json' -X POST https://<host>/api/devices -d '{"uuid":"0f8fad5b-d9cb-469f-a165-70867728950e","label":"CLI"}'
curl -sS -b cookies -H 'Content-Type: application/json' -X POST https://<host>/api/sync/hello -d '{"device":"0f8fad5b-d9cb-469f-a165-70867728950e","plan":"<plan uid>","anchor":null,"commandVersion":1,"formatVersion":8,"pending":0}'
curl -sS -b cookies -H 'Content-Type: application/json' -H 'X-Op-Id: 6f1c…(8–64 [A-Za-z0-9-])' -H 'X-Device-Id: 0f8fad5b-…' -H 'X-Sync-Epoch: <epoch>' -X POST https://<host>/api/plan/edit -d '{"rev":12,"ops":[{"op":"step.update","uid":"<step uid>","set":{"title":"Comprar pintura"}}]}'
curl -sS -b cookies https://<host>/api/ops/6f1c…
```

## 5. The six-hour rule and the anchor

- The anchor is `base64url(JSON {v:1, a: account uid, d: device, p: plan uid, t: server ms, r: rev, e: epoch}) . HMAC-SHA256` with a
  key derived from the session secret (`JWT_SECRET` or the generated one: shared by every replica).
  The last one issued is also stored in `sync_anchors` (device + plan).
- While connected and reconciled the client refreshes it every `OFFLINE_SYNC.anchorRefreshMs` (60 s),
  so the start of an episode is at most that much earlier than the real cut (conservative).
- When access is lost (connection monitor) or the first command is queued, the last anchor is frozen
  as `episode` (IndexedDB, with the queue). Pings, failed attempts, new commands and a brief
  reconnection never move it; only an empty queue (sent, or resolved by the person) takes a new one.
- On reconnection the hello presents the frozen token; the server checks signature, scope (account,
  device, plan), epoch and computes `elapsed = server_now − anchor.t` with **its own clock**:
  `fresh` iff `0 ≤ elapsed ≤ 21 600 000 ms` (`AUTO_REPLAY_MAX_S`), `stale` above, `clock` when negative.
  The phone's clock, time zone and sleep never take part. The client re-checks the number.
- Review reasons (`ReviewReason`): `stale`, `missing-anchor`, `invalid-anchor`, `scope`, `epoch`, `clock`,
  `account`, `plan`, `device`, `version`, `permission`. A queue in review is never sent automatically;
  the person can apply each command (or all) on the current version — a **new** command with a new id,
  `approved`, still checked by the server — download them as a JSON draft, copy them as text, or
  discard them (confirmed).

## 6. Reconciliation (client coordinator `offline/replay.ts`)

1. Connected changes first: the queue waits for every change in flight (`whenNoChangesInFlight`) and
   reads the plan again when one settled before sending the next command.
2. One sender per account + plan across tabs: Web Locks (`navigator.locks`, `ifAvailable`), or an
   IndexedDB lease (`OFFLINE_SYNC.leaseMs`, renewed) when the browser has none. Another tab sending:
   state `elsewhere`.
3. Hello → `decideReplay` (pure) → `checkNow` (sync) → FIFO, one by one. Each command is persisted as
   `sending` + `uncertain` **before** its request leaves; after a reload its receipt is asked first.
4. Bases: an edit is sent on its original revision unless everything after it is this device's own
   replayed changes or other changes that touch nothing it touches (checked with the change log and the
   same `touchedByEdit` rule as the API); a progress command continues from the versions its own replayed
   commands produced. Another device's change of the same step is never skipped: the server answers
   409 and the queue stops (`conflict`) with base / local / server values and the reason.
5. Applied: the confirmed copy takes the server's result and the command leaves the queue **in the same
   IndexedDB transaction** that writes the new copy. Empty queue: a new anchor.
6. Transient failures (no network, 5xx, 429, timeouts) keep the command and retry with backoff
   (`retryMinMs` → `retryMaxMs`); 401 stops (sign in); 403 / `epoch-mismatch` → review.
7. The scope is checked again after every wait: when the account or plan on screen changed while a
   command was in flight (sign-out, another account), the replay stops and nothing of the answer
   reaches the screen, the copy or the queue of the new scope. The command stays in the queue of its own
   scope as it was saved before it left (`sending`, `uncertain`): when that scope opens again its receipt
   is asked first, so it is never applied twice nor lost. The same holds for the snapshot a sync reads
   and for the undo history (an undo recorded in one account or plan is never applied in another).

## 7. Local storage (IndexedDB `action-plan-offline`, version 1)

| Store | Key | Content |
| --- | --- | --- |
| `meta` | key | `installation`, `devices` (account → device UUID), `pointer` (last account + plan, `signedOut`) |
| `snapshots` | `account|plan` | `SnapshotRecord` format 1: the whole `PlanResponse` confirmed by the server (document, progress, lines, tabs, files' references, head), session, settings, notes, epoch, build, `confirmedAt` |
| `queue` | `opId` (index `[scope, order]`, `accountUid`) | `QueueEntry` (command, targets, base revision/head/epoch, status, uncertain, conflict, review, before) |
| `anchors` | `account|plan` | last anchor + frozen episode |
| `prefs` | `account|plan|device` | device view preferences (version, dirty) |
| `leases` | name | single sender fallback |

Every write is one transaction (a failed write keeps the previous copy). Quota errors are told apart
(`VaultError.kind = 'quota'`): the snapshot keeps the previous copy and the app offers «Liberar
espacio» (erases cached files, thumbnails and on-demand code, then writes again); a command that cannot
be queued keeps the form open as a draft. Without IndexedDB the app works in memory and says that
nothing survives a reload (and warns before leaving with pending changes). A newer `snapshot.format` is
kept and not read («incompatible»); an upgrade of the database adds stores, never drops data.
Signing out erases the account's copy and view on this device, keeps its unsent commands and their
anchors privately (sent when the same account signs in again here); «Reload everything» keeps the queue
and the device identity and erases the copies.

## 8. Start and service worker

- `orchestrateStart` (`offline/start.ts`): local read (bounded `localReadTimeoutMs`) and server check
  (`/api/ping` + `/api/auth/me`, bounded `bootPingTimeoutMs` / `bootSessionTimeoutMs`) in parallel. The
  copy shows as soon as it is read unless the API already said «sign in»/«denied»/another account; a
  late or failed network answer and the watchdog (`bootWatchdogMs`) never replace it. Problems:
  `first-visit`, `evicted`, `corrupt`, `incompatible`, `unreachable`, `captive`, `denied`, `slow`.
- The splash leaves at most `OFFLINE_SYNC.splashExitMaxMs` after the first usable view.
- Reconnection (`refreshAfterReconnect`): from a local copy, the connected start (the server's plan
  replaces the copy when loaded; on failure the copy stays); from a connected session, sync, device
  preferences and the queue. Then `checkSiteVersion` (a new build installs only when nothing would be
  interrupted).
- Service worker (`vite/pwa-plugin.ts` → `/sw.js`): a version is installed whole or not at all (a build
  with a missing file never replaces a working one), **waits** until the page posts `SKIP_WAITING`
  (never during a change, an editor, the queue being sent, or offline), keeps the previous version's
  files (`KEEP_VERSIONS = 2`), serves every navigation (`/`, `/?view=…`, `/shr/…`) from the installed
  interface of its version, installs the calendar, the editors and every language with the core (not
  the PDF viewer, the image encoder, the animation binary, the administration or the share viewer), and
  keeps step files (LRU 40 / 40 MiB) and thumbnails (LRU 400), erased on sign-out. Manifest: `id`,
  `start_url` and `scope` are `/` (unchanged).

## 9. Browser tests (Playwright) — for the infra engineer

What node tests cannot show (a real service worker, Cache Storage, IndexedDB of a real browser, iOS
Home Screen storage) needs a browser. The app exposes three markers on `<html>` (never plan data):

- `data-offline-copy`: ISO time the copy was last written (exists after a connected load);
- `data-offline-source`: `server` or `local` (where the plan on the screen comes from);
- `data-offline-pending`: number of changes waiting on this device.

«Open offline after a connected load» (desktop 1366×587, iPhone SE 375×667, Android 360×640):

```ts
const context = await browser.newContext({ serviceWorkers: 'allow', viewport });
const page = await context.newPage();
await page.goto(BASE_URL);
// sign in as the test user …
await page.waitForFunction(() => navigator.serviceWorker?.controller !== null);   // the SW controls the page
await page.waitForFunction(() => !!document.documentElement.dataset.offlineCopy); // the copy is written
await context.setOffline(true);
await page.reload();                                   // cold start offline (also try a new page in the same context)
await page.waitForFunction(() => document.documentElement.dataset.offlineSource === 'local');
await expect(page.locator('.offline-notice')).toContainText(/Sin conexión|Offline/);
await expect(page.getByRole('heading', { name: /No se puede conectar|Todavía no hay/ })).toHaveCount(0);
// navigate: board, calendar, a step sheet; edit a step title → «Cambio local» on its sheet
await page.reload();                                   // the change survives
await page.waitForFunction(() => document.documentElement.dataset.offlinePending === '1');
await context.setOffline(false);
await page.waitForFunction(() => document.documentElement.dataset.offlinePending === '0', null, { timeout: 30_000 });
```

Variants: a new context without a session (expect «Todavía no hay una copia…»); a captive portal
(`page.route('**/api/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<html>portal</html>' }))`:
the copy stays); `401` from `/api/auth/me` with the API's JSON body (the copy is hidden, sign-in shows);
two contexts of the same account (different `localStorage`/IndexedDB → two device UUIDs) with different
tabs and views (`GET /api/devices` lists both); one context, two accounts (the second never sees the first's copy).
iOS must be checked by hand from the Home Screen installation that saved the data, and in Safari.
