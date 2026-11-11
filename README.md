# Action Plan 8

A web application to follow personal or team plans as a **diagram of lines and steps**, like a metro map. Each *line* is an area of the plan (Documents, Health, Trip…) with its own colour, goal and priority; each *step* is a task, a wait, a decision, a milestone, a document or an uncertainty, connected to the steps it depends on. *Tabs* group lines by topic.

- **Accounts.** Every user has their own plan. The **administrator** (defined in `.env`) manages accounts and the instance and has no plan: requests from the registration form (with an optional avatar), approval, freezing, deletion, custom e-mails to a user, the activity log, the table of IP addresses, database trimming, the **mail server** (configured, tested and verified in the panel), the **PostgreSQL backup** (on/off, clone again, restore) and the **purge of unused files** in S3 (with a preview). Administrators never see tutorials.
- **States of a step.** Pending, **doing** (Haciendo, not the same as done), done, cancelled and failed, with their history; forcing a state shows the rule that would break and asks for a confirmation that the server checks again (audit: who, when, why). Every event is classified the same way in every view: *failed, cancelled, off route, time conflict, doing, done, to do, waiting*.
- **Edit in the app.** One node editor for creating and editing, in a **guided mode** (default) or an **advanced mode** (a checkbox in Settings, per device), with the same rules: dates, ranges and windows with **sliders** synced with exact fields (`17:30 ± 1 h` = 16:30–18:30), money and partial amounts, **single or multiple decisions** with *Discard / Restore* per option, priorities **very high / high / normal / low** inherited from the line, blocking events and **exclusive (XOR) groups**, boxes inside boxes, and «N business days after completing». Every change is checked by the server and must be **confirmed by it in time** (see [Timeouts](#timeouts)); a late or lost answer is asked about instead of guessed, nothing is applied twice, and a failed edit can be **sent again** («Volver a intentar») without retyping it.
- **Diagram.** A metro map of lines and steps with **static tracks** (no moving marks), titles readable much further out, right-click / long-press / Shift+F10 menus on steps, lines, connections and the background (insert a step between two, order the lines, highlight connections, undo/redo), **Ctrl/⌘-click to select several steps and complete them at once** (desktop; Escape clears the selection), a click on a step's **circle** completes it when it can be done, the direct requirements and next steps of every step, nested boxes, drawing in stages for large plans, and a **PNG** export with an opaque background.
- **Board, calendar and lists.** An **automatic Kanban** (To do · Doing · Done, drag and drop or keyboard, **Alt+4**) that always shows what is in progress; a calendar that goes to any future month, creates an event with a **right click on a day or an hour**, shows series and their exceptions, and has *Full* and *Real summary* («Decide for E» where branches meet again); the Steps panel leaves out events blocked for more than three days; a **search** box (Ctrl+Shift+F) over titles, lines, tags, tabs, descriptions and attachment names.
- **Shortcuts.** Ctrl+Shift+E import YAML, Alt+1/2/3 diagram / board / calendar (top row and numpad), Ctrl+Shift+S settings, Ctrl+S save, Shift+F10 menu, Escape, Enter; holding Ctrl alone on a computer shows the key map; every shortcut can be **reassigned in Settings** (conflicts are refused with the reason).
- **AI assistant and YAML.** One **robot button** in the sidebar: replace the plan or edit it, with the request kept as a draft and an example suggestion; it downloads **one Word document per operation**, whatever the size of the plan (its part 0 in your language, only Part C authorises changes, the base YAML is data). In **Options**: download the whole plan as **one YAML file** (also a private copy with the share history, the notes and the file references) and **upload a YAML** directly (preview of every change, deletions confirmed one by one, `.yaml.txt` accepted). The file is `format: 8` with English keys; large deliveries come in parts with a header and a footer.
- **Without connection.** The interface and a complete copy of what the account can read (plan, views, progress, notes) stay on the device: the app opens, reloads and navigates without network on phones and computers, in the browser and installed. Changes made offline are kept in order and sent when the server is back **if no more than six hours passed** (counted by the server's clock); otherwise they wait for a review. When the server is reachable again, the page and its data are refreshed automatically.
- **Files.** Photos and PDF, Markdown or text documents on any step and line, with square thumbnails and read-only viewers, kept in an **S3-compatible storage** under `users/<account uid>/documents|thumbnails|avatars/<sha256>-<timestamp>.<ext>` (the bundled server writes plain files to the `s3/` folder, or your own S3). Storage failures are told apart and retried when they are temporary; the rest of the view keeps working.
- **Tabs, shared links and notes.** Tabs group lines by topic; a read-only link `https://<your site>/shr/<token>` shows some tabs and updates live; the list keeps **active, expired and revoked** links (copy, revoke, history). Plain-text **notes** apart from the plan can be **archived and restored**.
- **Several devices.** Each installation has its own identity and its own view (tab, mode, zoom, board column, calendar month); the content of the plan syncs between devices.
- **Five interface locales**: Español (Spain flag), English (England flag, British English), Português (Portugal flag, Brazilian Portuguese), Français (France flag, Canadian French) and «Other languages» in American English; times in 12 or 24 hours. Appearance: device, light or dark (computer, sun and moon icons).
- **Installs as an app** (PWA) with the browser's own install dialog when it offers one and illustrated guides otherwise, light and dark icons, and **reminders** (push notifications) planned by the server for every occurrence.

> **Golden rules**
> 1. **Keep your own copy of `.env`** somewhere safe. It holds the administrator password, the database password and the storage keys; do not overwrite it when you update the application, and let only the owner of the server read it (`chmod 600 .env`).
> 2. **Never run `docker compose down -v`.** The `-v` option deletes the volumes, which means the database with every plan, every account and all the progress. `docker compose down` (without `-v`) is safe.
> 3. **Protect `.env` and `template.env`** (and every copy of them that holds real values): they are the only place of the credentials.
> 4. **Never delete the `s3/` folder.** It holds every photo and document (it is a folder of this computer, not a Docker volume). Back it up together with the database.

---


## What changed in version 8 (infrastructure)

- **A new, empty instance**: v8 is installed from scratch with its own PostgreSQL and S3 bucket; nothing is migrated from v6 or v7 ([docs/operation.md](docs/operation.md)).
- **PostgreSQL only** (main and backup); MySQL and MariaDB are gone from the deployment.
- **One folder per container** under `src/`, each with its own `Dockerfile`; images `action-plan-<service>:8`.
- **The tests gate every image**: each Dockerfile runs typecheck and the suite (with coverage; the API also against a real PostgreSQL and S3 started inside the build) before it builds, and a failing test produces no image ([docs/testing.md](docs/testing.md)).
- **Timeouts ×1.3** in every layer, and **65 s for generating the Word documents** (2.5 × the adjusted timeout) with the gateway and the browser waiting a little longer ([docs/timeouts.md](docs/timeouts.md)).
- **Gateway**: `worker_connections 768`, request bodies up to **128 MiB** on the upload routes (a larger one gets a clear `413 request-too-large`), shared views under **`/shr/{token}`** on the same host.
- **Separate public addresses** for the site and the API (same origin or not), apart from the internal hosts ([docs/environment.md](docs/environment.md)).
- **Replicas on several hosts** with Docker Swarm (`stack.yml`) and a redundant entrance ([docs/swarm.md](docs/swarm.md)).
- **`template.env`** documents every variable read by v8, with a base case and variants; a test keeps it complete.

## Contents of the delivery

```
Action_Plan_v8/
├── compose.yml          services of one host: gateway, app, backend, migrate, s3, db, backup, db-backup
├── stack.yml            the same for Docker Swarm (several hosts, secrets, two gateways)
├── .env                 the settings of this installation (example values; chmod 600)   ← edit it
├── template.env         every setting explained: base case, variants, internal variables
├── docs/                operation, environment, timeouts, Swarm, tests, reports of v8
├── s3/                  your files (created at run time by the s3 service)               ← back it up
└── src/                 the npm workspace (run npm commands here)
    ├── app/             the site, React + Vite + Tailwind, PWA      (Dockerfile, serve/server.mjs, e2e/)
    ├── backend/         the API, Fastify + Kysely, and «migrate»    (Dockerfile, test-docker/)
    ├── gateway/         nginx                                         (Dockerfile, templates)
    ├── s3/              the bundled S3-compatible storage, versitygw  (Dockerfile)
    ├── shared/config    every tunable value (limits, sizes, timings…)
    ├── shared/i18n      the messages of the five locales
    ├── shared/core      format 8, engine, layout, sanitizers (browser and server)
    └── data/            examples (each with its prompt.docx), schema, manual of the format
```

## How it fits together

```
browser ──► (your TLS proxy / balancer) ──► gateway ×1–2 (nginx, HOST_PORT)
                                              ├── /, /shr/{token} ──► app ×APP_REPLICAS          the site and the PWA
                                              └── /api/ ────────────► backend ×BACKEND_REPLICAS ──► db (PostgreSQL 18, main)
                                                                         │                       └► backup PostgreSQL (backup process)
                                                                         └──────────────────────► s3 (versitygw) ──► ./s3
```

- **gateway** is the only service with a published port. It balances the instances of `app` and `backend`, limits the request rate per address (sign-in more strictly), refuses bodies over `GATEWAY_BODY_MAX`, never serves hidden or secret files, replaces the client's `X-Forwarded-For` with the real address and adds the key the API expects.
- **app** and **backend** live in an internal network without a way out; the database and the storage are in two more internal networks that only the API reaches. The API has an outgoing network for push notifications (and an external database or S3).
- **migrate** runs once before the API: schema (one initial migration), secrets, administrator, first user, gateway key, bucket. Then the API instances start, and the gateway last.
- **Nothing is kept on the disk of an instance** (read-only file systems): sessions, revisions, the results of changes and shared links live in PostgreSQL, files in S3. Any instance answers any request; losing one loses nothing.

## Quick start (a new, empty instance)

1. Docker with Compose v2.20 or newer.
2. Edit `.env` (or start from `cp template.env .env`): replace every `change-this…` value, set `ADMIN_USERNAME`, `INITIAL_USER_USERNAME`, `ALLOWED_HOSTS`, `PUBLIC_APP_URL` and `TZ`; then `chmod 600 .env` and keep a copy of it somewhere safe.
3. Build and start everything (the tests run inside the build; a failing test produces no image):

   ```bash
   docker compose up -d --build
   docker compose ps
   ```

4. Open `http://localhost:8080` (or your `HOST_PORT`, or `PUBLIC_APP_URL` behind your proxy). Sign in as the administrator to create or approve accounts, or as the first user.
5. Optionally free the build space: `docker builder prune -f` and `docker image prune -f --filter label=org.action-plan.stage=build`.

To stop: `docker compose down` (**never** with `-v`). Updating, rollback, backups and the cache of the tests: [docs/operation.md](docs/operation.md). Several hosts: [docs/swarm.md](docs/swarm.md).

## Behind a proxy, HTTPS and addresses

- Terminate TLS in a proxy in front of the gateway (Nginx Proxy Manager, Caddy, a load balancer, Cloudflare), forward `/`, `/api/` and `/shr/` to `HOST_PORT`, send `X-Forwarded-Proto: https`, and list that proxy in `TRUSTED_PROXIES`. Give it a timeout of at least `GATEWAY_DOCX_TIMEOUT` (67 s) and a body limit of at least `GATEWAY_BODY_MAX` (128 MiB).
- `PUBLIC_APP_URL` is the public address of the site; `PUBLIC_API_URL`, only when the API is on another origin. Their combinations (same origin, another origin of the same site, another site) and what browsers require for cookies and CORS are in [docs/environment.md](docs/environment.md).

## Allowed addresses

`ALLOWED_HOSTS` lists the domains and IP addresses the site answers to, separated by commas:

```
ALLOWED_HOSTS=localhost,192.168.1.5,plan.example.com
```

- `0.0.0.0` allows every address (useful for testing, not recommended on the internet).
- `*.example.com` allows every subdomain of `example.com`.
- Ports, schemes and paths written by mistake are ignored (`https://example.com:8443/` is read as `example.com`).

A request for any other address gets an error page in the visitor's language (HTTP 421), and the API answers with an error. Both the site and the API check the list.

## Shared links

From the share dialog a person creates a read-only link to some tabs, or to the whole plan, optionally with an expiry date, and sees, copies and revokes the links already made. The link is **`{PUBLIC_APP_URL}/shr/{token}`** (a 16-character token of lowercase letters and digits), on the same host as the site: the gateway sends `/shr/` to the site, which opens the read-only view when the link is opened directly or reloaded, never lets search engines index it and never sends the token in a `Referer`; the view reads its data from the public API `/api/share/{token}`. Without `PUBLIC_APP_URL` the link uses the address the site is opened on. No extra DNS name, certificate or proxy rule is needed (v7's `SHARE_BASE_URL` and `SHARE_SUBDOMAIN` are gone).

Whoever opens a link sees only the lines of the tabs chosen; what those lines depend on in other tabs appears only as anonymous steps. The server refuses every change through a link. A revoked or expired link answers 410 at once (an unknown one 404), and views already open empty themselves at their next check.

## Timeouts

Every default timeout of v7 that covers a request or a transfer is 30 % longer in v8 (the gateway's idle read 10 → 13 s, a request of the browser 20 → 26 s, an S3 request 30 → 39 s…), and the Word documents get 65 s of generation. Values set in your `.env` are kept. The full inventory, the order of the layers and what each variable does: [docs/timeouts.md](docs/timeouts.md).

## Accounts and passwords

| Account | Where it lives | What it can do |
|---|---|---|
| Administrator | `.env` (`ADMIN_*`), written to the database again at every start | Approve account requests, create accounts, edit their profiles and notes, set their passwords, freeze and unfreeze them, delete them (with all their data); read the activity log (last 1000 entries) and the table of IP addresses; trim the database. It has no plan, and its password can only be changed in `.env`. |
| Users | Database | See and edit **their own** plan, attach files, change their password, profile and language. They cannot see other accounts. |

- **Registration** (`REGISTRATION_ENABLED`): from the sign-in page, people ask for an account with their given names, family names, date of birth, phone, e-mail, username and password. It works once the administrator approves it.
- **The administrator creates accounts with only a username and a password**; everything else can stay empty. A user whose profile is incomplete is reminded now and then (never forced) to complete it.
- **Usernames are the identity of an account and never change.** The ones people choose accept only `A-Z a-z 0-9 . _ -` (2 to 64 characters); the administrator may use any name that can be typed (1 to 64 characters, no invisible characters, no spaces at the ends or doubled), and so may the accounts of `.env`.
- **Passwords chosen by users** must have at least 8 characters, an uppercase letter, a lowercase letter, a symbol, and at least 2 digits that are not all next to each other; they cannot start or end with a symbol, and cannot contain `\`, `(`, `)`, `/` or `` ` ``. These rules do **not** apply to the administrator (whose password is in `.env`) nor to the passwords the administrator sets.
- Setting a password, freezing or deleting an account closes its open sessions. Deleting an account removes its plan, progress, files, tabs, tokens and sessions, (v8 keeps no per-replica YAML backup on disk: the separate backup PostgreSQL holds the copies).

These rules are values in `shared/config/src/identity.ts`: change them there and rebuild.

## Plans

- Every new account starts with an empty plan. *Add*, the right-click menus of the diagram and the calendar open the **node editor** (guided or advanced); a step's sheet changes its state, explains what blocks it (in stages: what can be done in parallel and what has to wait) and opens its requirements and next steps.
- **Tabs** group lines by topic; the main tab always shows everything. After signing in, a menu offers every tab and the whole plan.
- **Priorities** are very high, high, normal (default) and low, on lines and steps (a step without its own priority inherits the line's). A pending event is highlighted from 1 week (very high), 48 h (high), 24 h (normal) or 6 h (low) before its date.
- **Dates** may be relative and anchored to when a step was really completed (`TRAMITE.done + 5 bd` counts business days from the next day, with the plan's working days and holidays).
- **The file is `format: 8`** (described in [`data/README.md`](data/README.md), with its JSON Schema in `data/schema/`): `mode: full` replaces the plan, `mode: update` changes only what the file brings — **leaving something out never deletes it**, a deletion is an explicit `delete:` by uid and is confirmed one by one. Progress is part of the file (`state`), and the app explains progress that makes no sense.
- **Limits:** 16,384 steps per file or part, 1,048,576 steps per plan (`PLAN_STEPS_MAX`, counting every step of `repeat`), 64 MiB = 67,108,864 bytes of YAML per delivery (`MAX_UPLOAD_BYTES`, the sum of its parts) and a request body of at most 128 MiB at the gateway. An assistant writes at most 10,000 steps per file: larger plans come as `<name>.part1.yaml`, `<name>.part2.yaml`…, each a valid YAML with its `part:` header and `end:` footer; they are uploaded together and checked as one plan.
- `data/examples/` has 13 examples (in Spanish), each with the Word the app generates for it.

The database is the source of truth; the separate backup process copies every committed change to a second PostgreSQL.

## Files attached to steps and lines

| Kind | Accepted | What happens to it |
|---|---|---|
| Photos | Camera or photo library (JPEG, PNG, WebP, AVIF…), up to 100 MiB | The browser removes its metadata, scales it to fit in 2048 × 2048 pixels keeping its proportions (smaller photos keep their size) and converts it to WebP at quality 0.95; the server decodes and re-encodes it again (WebP quality 95), so nothing but the picture is kept, without lowering the quality silently. Stored up to 16 MiB. |
| PDF | `.pdf`, up to 32 MiB and 2000 pages | Opened by the server with pdf.js in a separate thread with limited time and memory: encrypted, broken or longer PDFs are rejected. The viewer draws its pages as images, so its scripts and forms never run; downloads are served as attachments with a sandbox policy. |
| Markdown, text | `.md`, `.txt`, up to 4 MiB | Must be text (UTF-8, no binary data). Markdown is displayed through a sanitizer (no HTML, no scripts). |

- Up to **32 files of each kind** per step and per line (line files: *Files* in the line's menu, or the *Files* tab of its editor). Every file gets a **square thumbnail** (the photo or the first page, enlarged and cropped to fill it; the step shows the first one), a read-only viewer (photos with zoom, PDFs page by page, Markdown rendered, text as it is), a download button and a delete button (with confirmation, also from the viewer).
- Each account has **10 GiB** (`STORAGE_QUOTA_MB`); from **9 GiB** (`STORAGE_WARN_MB`) the app warns every time it opens.
- **Storage:** files go to an S3-compatible storage under `users/<account uid>/documents/<sha256>-<timestamp>.<ext>` (thumbnails under `…/thumbnails/`, avatars under `…/avatars/`), never to the database; PostgreSQL keeps the catalog of objects and who refers to them, and the administrator can purge the ones nobody uses (with a preview, never one a restorable backup still needs). By default it is the bundled `s3` service, which writes them as plain files to the `s3/` folder next to `.env` (a bind mount, not a volume: back it up as any folder). To use AWS S3, Cloudflare R2, Backblaze B2, MinIO, Garage…, remove `s3` from `COMPOSE_PROFILES` and set the `S3_*` variables (see `.env`). The API waits for the storage when it starts; if the storage stops later, plans keep working and only files report that they are unavailable.
- Installed apps keep a limited copy for viewing and clean it when it is no longer needed.

## Large plans

The diagram draws only what is around the view (a spatial index), in stages for large plans (line boxes, boxes, steps, connections, titles, texts, thumbnails), while the view stays usable; tracks are static. Far away, every step keeps one large, legible title. Reading and checking a file of 16,384 steps takes well under a second on a laptop (measured in Node; numbers in `docs/v8/reports/core.md` and `diagram.md`).

## Settings (`.env` and `template.env`)

`template.env` explains every variable (purpose, default, values and units, when it is required, when to leave it empty, the example credentials to replace) with a base case and commented variants (API on another origin, external PostgreSQL, external S3, TLS, replicas, Swarm, backup disabled). `.env` holds the same settings with example values. Everything that does not depend on the installation (sizes, limits, rules, colours, timings…) lives in `src/shared/config/src/`: change it there and rebuild. Details: [docs/environment.md](docs/environment.md).

## Database

PostgreSQL 18 is bundled (profile `postgres`) and is the only engine of v8; an external server works as well (for example AWS RDS: remove `postgres` from `COMPOSE_PROFILES` and set `DB_HOST`, `DB_USER`, `DB_PASSWORD` and `DB_SSL=aws-rds`, or `DATABASE_URL`). The schema is created by `migrate` from one initial migration. A second, separate PostgreSQL receives the copies of the backup process.

Command line tools (inside an API container):

```bash
docker compose exec backend node server.mjs db:export > backup.json        # every table as JSON
docker compose exec -T backend node server.mjs db:import - < backup.json   # replaces the database contents
docker compose exec backend node server.mjs check /app/data/examples/mudanza/tasks.yaml
docker compose exec backend node server.mjs uid 5                         # new 64-character identifiers
```

## Security

- Every input is cleaned in the browser before it is sent and checked again in the API when it arrives (texts, keys, dates, YAML, files).
- Passwords are stored with bcrypt; sessions travel in an `HttpOnly` cookie, `SameSite=Lax` by default (`SESSION_COOKIE_SAMESITE`; `Secure` behind HTTPS), and a change made with that cookie from a foreign origin is refused (CSRF); CORS gives credentials only to exact origins; sign-in, registration and password changes are rate limited at the gateway and in the API.
- The API and the database are not reachable from outside: only through the gateway, which signs every request with its key.
- The site sends a strict Content Security Policy, everything is served from the server itself (no CDNs), and only the addresses in `ALLOWED_HOSTS` are answered (with a separate API origin, the site's policy allows exactly that origin).
- About the browser console: warnings such as *“Unrecognized feature: 'browsing-topics'”* or *“'interest-cohort'”* in `Permissions-Policy` come from a proxy or host in front of the site (this site only sends `camera=(self), microphone=(), geolocation=(), payment=(), usb=()`), and *“Banner not shown: beforeinstallpromptevent.preventDefault() called”* is expected: the app shows its own *Install* button instead of the browser banner.
- `.env` and `template.env` never enter an image (see `src/.dockerignore`); the site and the gateway receive none of its passwords. In Swarm the passwords are Docker secrets (`NAME_FILE`).
- The production images contain no source code and no development tools. Packages with critical vulnerabilities are not allowed in them (checked with `npm audit --omit=dev`), and deprecated packages are only allowed while building.

## Development

```bash
cd src
npm ci --no-audit --no-fund --ignore-scripts   # every workspace (Node 24 or newer)
npm run typecheck       # TypeScript in every workspace
npm test                # core, i18n, backend and app tests
npm run coverage        # the same tests measuring coverage (coverage/ of each workspace)
npm run test:docker     # the API on a real PostgreSQL and S3 (inside the backend image's test stage)
npm run test:e2e        # Chromium, Firefox and WebKit against the final images (needs Docker)
npm run schema          # regenerates data/schema/tasks.schema.json
npm run docs            # regenerates data/examples/*/prompt.docx
npm run dev:backend     # API with reload (needs a database: see the DB_* variables)
npm run dev:app         # site with Vite (DEV_API_URL and DEV_GATEWAY_KEY point it to the API)
```

- Each container has its folder and `Dockerfile` under `src/` (`app/`, `backend/`, `gateway/`, `s3/`); the build context is always `src/`.
- `backend/` builds into one bundle (`dist/server.mjs`) plus three runtime packages (`sharp`, `@napi-rs/canvas`, `pdfjs-dist`); `app/` builds a static site served by a dependency-free Node server (`app/serve/server.mjs`).
- Tests of every kind, the barrier of the Dockerfiles and how to add tests: [docs/testing.md](docs/testing.md).
