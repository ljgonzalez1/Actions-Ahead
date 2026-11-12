# Action Plan v0.8.3

A self-hosted web application to follow personal or team plans as a **diagram of lines and steps**,
like a metro map. Each *line* is an area of the plan (Documents, Health, Trip…) with its own colour,
goal and priority; each *step* is a task, a wait, a decision, a milestone, a document or an
uncertainty, connected to the steps it depends on. *Tabs* group lines by topic.

It runs with Docker Compose (one host) or Docker Swarm (several hosts): an nginx gateway, a React
PWA, a Fastify API, PostgreSQL 18 and an S3-compatible storage. Every image runs its own tests while
it is built: a failing test produces no image.

**Contents:** [Features](#features) · [Quick start](#quick-start) · [What is new in 0.8.3](#what-is-new-in-083) ·
[Repository layout](#repository-layout) · [How it fits together](#how-it-fits-together) ·
[Settings](#settings-env-and-exampleenv) · [Addresses, proxies and HTTPS](#addresses-proxies-and-https) ·
[Accounts](#accounts-and-passwords) · [Plans and examples](#plans-and-examples) · [Files](#files-attached-to-steps-and-lines) ·
[Large plans](#large-plans) · [Shared links](#shared-links) · [Backup](#backup) · [Activity log](#activity-log) ·
[Timeouts](#timeouts) · [Security](#security) · [Development](#development) · [Documentation](#documentation)

---

## Features

- **Accounts.** Every user has their own plan. The **administrator** (defined in `.env`) manages accounts and the instance and has no plan: requests from the registration form (with an optional avatar), approval, freezing, deletion, custom e-mails to a user, the rolling **activity log**, the table of IP addresses, database trimming, the **network settings** (allowed hosts, addresses of the API, CORS origins), the **mail server** (configured, tested and verified in the panel), the **PostgreSQL backup** (off by default; on, off, restore), the **purge of unused files** in S3 (with a preview) and the **download of any account's plan as YAML**. Administrators never see tutorials.
- **States of a step.** Pending, **doing** (not the same as done), done, cancelled and failed, with their history; forcing a state shows the rule that would break and asks for a confirmation that the server checks again (audit: who, when, why). Every event is classified the same way in every view: *failed, cancelled, off route, time conflict, doing, done, to do, waiting*.
- **Edit in the app.** One node editor for creating and editing, in a **guided mode** (default) or an **advanced mode** (a checkbox in Settings, per device), with the same rules: dates, ranges and windows with **sliders** synced with exact fields (`17:30 ± 1 h` = 16:30–18:30), money and partial amounts, **single or multiple decisions** with *Discard / Restore* per option, priorities **very high / high / normal / low** inherited from the line, blocking events and **exclusive (XOR) groups**, boxes inside boxes, and «N business days after completing». Every change is checked by the server and must be **confirmed by it in time** (see [Timeouts](#timeouts)); a late or lost answer is asked about instead of guessed, nothing is applied twice, and a failed edit can be **sent again** without retyping it.
- **Diagram.** A metro map of lines and steps with **static tracks**, titles readable much further out, right-click / long-press / Shift+F10 menus on steps, lines, connections and the background (insert a step between two, order the lines, highlight connections, undo/redo), **Ctrl/⌘-click to select several steps and complete them at once** (desktop; Escape clears the selection), a click on a step's **circle** completes it when it can be done, nested boxes, and a **PNG** export with an opaque background. Large plans are laid out in slices so the page always stays responsive (see [Large plans](#large-plans)).
- **Kanban, board, calendar and lists.** Four views in the side bar: **Diagram**, **Kanban** (an automatic Kanban: To do · Doing · Done, drag and drop or keyboard), **Board** (one column per line, swiped sideways on phones) and **Calendar**; a calendar that goes to any future month, creates an event with a **right click on a day or an hour**, shows series and their exceptions, and has *Full* and *Real summary* views; the Steps panel leaves out events blocked for more than three days; a **search** box (Ctrl+Shift+F) over titles, lines, tags, tabs, descriptions and attachment names.
- **Shortcuts.** Ctrl+Shift+E import YAML, Alt+1/2/3/4 diagram / Kanban (on its «Doing» column) / board / calendar (top row and numpad), Ctrl+Shift+S settings, Ctrl+S save, Shift+F10 menu, Escape, Enter; holding Ctrl alone on a computer shows the key map; every shortcut can be **reassigned in Settings** (conflicts are refused with the reason).
- **AI assistant and YAML.** One **robot button** in the sidebar: replace the plan or edit it, with the request kept as a draft and an example suggestion; it downloads **one Word document per operation**, whatever the size of the plan (the whole YAML is embedded, up to 20 MiB; its part 0 is in your language, only Part C authorises changes, the base YAML is data). In **Options**: download the whole plan as **one YAML file** (also a private copy with the share history, the notes and the file references) and **upload a YAML** directly (preview of every change, deletions confirmed one by one, `.yaml.txt` accepted). The file is `format: 0.8.3` with English keys; large deliveries come in parts with a header and a footer.
- **Without connection.** The interface and a complete copy of what the account can read (plan, views, progress, notes) stay on the device: the app opens, reloads and navigates without network on phones and computers, in the browser and installed. Changes made offline are kept in order and sent when the server is back **if no more than six hours passed** (counted by the server's clock); otherwise they wait for a review.
- **Files.** Photos and PDF, Markdown or text documents on any step and line, with square thumbnails and read-only viewers, kept in an **S3-compatible storage** (the bundled server writes plain files to the `s3/` folder, or your own S3).
- **Tabs, shared links and notes.** Tabs group lines by topic; a read-only link `https://<your site>/shr/<token>` shows some tabs and updates live; the list keeps **active, expired and revoked** links. Plain-text **notes** apart from the plan can be **archived and restored**.
- **Several devices.** Each installation has its own identity and its own view (tab, mode, zoom, board column, calendar month); the content of the plan syncs between devices.
- **Languages.** The home page follows the visitor's language and can be changed there. Five interface locales: Español (Spain flag), English (United Kingdom flag, British English), Português (Portugal flag, Brazilian Portuguese), Français (France flag, Canadian French) and «Other languages» in American English; times in 12 or 24 hours. Appearance: device, light or dark.
- **Installs as an app** (PWA) with the browser's own install dialog when it offers one and illustrated guides otherwise, light and dark icons, and **reminders** (push notifications) planned by the server for every occurrence.

## Quick start

> **Golden rules**
> 1. **Keep your own copy of `.env`** somewhere safe and let only the owner of the server read it (`chmod 600 .env`). It holds the administrator password, the database passwords and the storage keys; do not overwrite it when you update the application. It is in `.gitignore`: never commit it.
> 2. **Never run `docker compose down -v`.** The `-v` option deletes the volumes: the database with every plan, account and progress. `docker compose down` (without `-v`) is safe.
> 3. **Never delete the `s3/` folder.** It holds every photo and document (a folder of this computer, not a Docker volume). Back it up together with the database.

1. Docker with Compose v2.20 or newer, and about 6 GB free for the build.
2. Create the settings and fill them in:

   ```bash
   cp example.env .env && chmod 600 .env
   ```

   Replace every `change-this…` value (`ADMIN_PASSWORD`, `INITIAL_USER_PASSWORD`, `DB_PASSWORD`,
   `S3_SECRET_KEY`, `BACKUP_DB_PASSWORD`) and set `ADMIN_USERNAME`, `INITIAL_USER_USERNAME`,
   `ALLOWED_HOSTS`, `PUBLIC_APP_URL` and `TZ`. Leave `JWT_SECRET`, `GATEWAY_SECRET`, `SECRETS_KEY`
   and the VAPID keys empty: they are generated once at the first start. Keep a copy of the result.
3. Build and start everything (the tests run inside the build):

   ```bash
   docker compose up -d --build
   docker compose ps          # gateway, app, backend healthy; migrate exited (0)
   ```

4. Check `curl -fsS http://localhost:8080/api/health` (`"db":"up","storage":"up"`), then open
   `http://localhost:8080` (or your `HOST_PORT`, or `PUBLIC_APP_URL` behind your proxy). Sign in as the
   administrator to create or approve accounts, or as the first user.
5. Optionally free the build space: `docker builder prune -f` and
   `docker image prune -f --filter label=org.action-plan.stage=build`.

To stop: `docker compose down` (**never** with `-v`). Updating, rollback, backups and the cache of the
tests: [docs/operation.md](docs/operation.md). Several hosts: [docs/swarm.md](docs/swarm.md).

## What is new in 0.8.3

A new deployment: v0.8.3 is installed from scratch with its own PostgreSQL and S3 bucket; nothing is
migrated from earlier installations ([docs/operation.md](docs/operation.md)).

- **Kanban and Board are two views of their own**, next to each other in the side bar (they were two
  tabs inside the board): *Kanban* is the automatic To do · Doing · Done, *Board* has one column per
  line. Each remembers its own choices per plan tab and device. The view shortcuts follow the side bar:
  Alt+1 diagram, **Alt+2 Kanban** (it opens on «Doing»), Alt+3 board, Alt+4 calendar. On phones the
  bottom bar holds the four views around «+»; the Steps panel is in the menu.
- **One version everywhere: 0.8.3.** Packages, images (`action-plan-<service>:0.8.3`), documents and the
  plan files: every `tasks.yaml` starts with **`format: 0.8.3`** (the JSON Schema and the documents
  for assistants say so too). Files of another format are refused with a message that names both
  versions.
- **`example.env`** replaces the old template: one documented block per variable (what it does, who
  reads it, its default, at least two examples), in the same shape as your `.env`.
- **The mail settings of the administration** load and save behind a proxy (the gateway no longer
  redirects `/api/admin/mail`).

- **The API at several verified addresses** (AP2_API_CADENA): `PUBLIC_API_URL` lists them in order
  (`self` is the site's own address). The app asks each one who it is, uses the first that answers as
  *this* installation (its identity and a fresh challenge only it can sign), and falls back to the next
  one when it stops answering. On another origin the session travels as a Bearer token (JWT), never as
  a third-party cookie.
- **The path of the API is set only in `.env`** (`API_BASE_PATH`, e.g. `/api/beta/v1/`): the API belongs
  to its database. The gateway answers the API only there.
- **Network settings in the administration** (AP2_RED_PANEL): allowed hosts, addresses of the API and
  CORS origins can be changed in the panel without editing `.env` (and restored to it). `CORS_ORIGINS=*`
  is allowed (credentials only for exact origins).
- **Backup** copies only committed transactions to a second PostgreSQL; it is **off by default**, and the
  copy is rebuilt only by turning it off and on again.
- **Rolling activity log**: 700 actions per account (`ACTIVITY_LOG_USER_MAX`), 1000 of the
  administration (`ACTIVITY_LOG_ADMIN_MAX`) shown together with the latest 200 of every account
  (`ACTIVITY_LOG_ADMIN_PER_USER`).
- **The administrator downloads the plan of any account as YAML** (also with its private sections);
  every download is written in the activity log.
- **Example plans in Spanish, English and Portuguese** (`src/data/examples/es|en|pt/`), with the Word
  document the app generates for each of them.
- **Home page in the visitor's language** (changeable there), per-language site names
  (`SITE_NAME_EN`, `SITE_DESCRIPTION_PT`…), the **United Kingdom flag** for English, and a larger,
  floating «See how it works» hint.
- **Large plans stay responsive**: the diagram is laid out in short slices that give the browser
  control back, so it never asks to wait or close the tab.
- **Assistant documents** accept requests of up to 1,000,000 characters (500,000 for the structure)
  and embed the whole YAML up to 20 MiB.
- A test keeps `example.env` complete. PostgreSQL is the only engine.

## Repository layout

```
Action-Plan-v0.8.3/
├── README.md            this file
├── compose.yml          services of one host: gateway, app, backend, migrate, s3, db, backup, db-backup
├── stack.yml            the same for Docker Swarm (several hosts, secrets, two gateways)
├── example.env          every setting explained, with examples: copy it to .env (variants, internal variables)
├── .gitignore           .env, s3/ contents, node_modules, coverage, dist…
├── docs/                operation, environment, timeouts, Swarm, PWA, push, tests, API guide, reports
├── s3/                  your files (written at run time by the s3 service)        ← back it up
└── src/                 the npm workspace (run npm commands here)
    ├── app/             the site, React + Vite + Tailwind, PWA      (Dockerfile, serve/server.mjs, e2e/)
    ├── backend/         the API, Fastify + Kysely, and «migrate»    (Dockerfile, openapi/, test-docker/)
    ├── gateway/         nginx                                         (Dockerfile, templates)
    ├── s3/              the bundled S3-compatible storage, versitygw  (Dockerfile)
    ├── shared/config    every tunable value (limits, sizes, timings…)
    ├── shared/i18n      the messages of the five locales
    ├── shared/core      format 0.8.3, engine, layout, sanitizers (browser and server)
    └── data/            examples per language (es, en, pt) with their prompt.docx, schema, format manual
```

## How it fits together

```
browser ──► (your TLS proxy / balancer) ──► gateway ×1–2 (nginx, HOST_PORT)
                                              ├── /, /shr/{token} ──────► app ×APP_REPLICAS          the site and the PWA
                                              └── API_BASE_PATH (/api/) ─► backend ×BACKEND_REPLICAS ──► db (PostgreSQL 18, main)
                                                                             │                       └► db-backup (backup process)
                                                                             └──────────────────────► s3 (versitygw) ──► ./s3
```

- **gateway** is the only service with a published port. It balances the instances of `app` and
  `backend`, limits the request rate per address (sign-in more strictly), refuses bodies over
  `GATEWAY_BODY_MAX`, never serves hidden or secret files, replaces the client's `X-Forwarded-For` with
  the real address and adds the key the API expects.
- **app** and **backend** live in an internal network without a way out; the database and the storage
  are in two more internal networks that only the API reaches. The API has an outgoing network for push
  notifications (and an external database or S3).
- **migrate** runs once before the API: schema (one initial migration), secrets, administrator, first
  user, gateway key, bucket. Then the API instances start, and the gateway last.
- **Nothing is kept on the disk of an instance** (read-only file systems): sessions, revisions, the
  results of changes and shared links live in PostgreSQL, files in S3. Any instance answers any request;
  losing one loses nothing.

## Settings (`.env` and `example.env`)

`example.env` explains every variable in one block each: what it does, who reads it and when, its
default (or `REQUIRED`), at least two examples (or every value), and the setting line. It ends with
commented variants (the API at several addresses, the API under another path, external PostgreSQL,
external S3, TLS, replicas, Swarm, backup not available) and the internal variables that are never set
by hand. Its credentials are `change-this…` placeholders and the generated keys are empty. Your `.env`
is made from it (`cp example.env .env`) and keeps the same shape with your values; it is never part of
the delivery and never enters git.

| In both files | Means |
| --- | --- |
| `NAME=value` | a setting of this installation |
| `# NAME=value` | an optional setting that is off; the line shows its default (remove `# ` to change it) |
| `## …` | documentation, never read; `##     NAME=value` lines are examples |
| `### …` | the titles of the sections |

Everything that does not depend on the installation (sizes, limits, rules, colours, timings…) lives in
`src/shared/config/src/`: change it there and rebuild. Details: [docs/environment.md](docs/environment.md).

## Addresses, proxies and HTTPS

- Terminate TLS in a proxy in front of the gateway (Nginx Proxy Manager, Caddy, a load balancer,
  Cloudflare), forward everything to `HOST_PORT`, send `X-Forwarded-Proto: https`, and list that proxy in
  `TRUSTED_PROXIES`. Give it a timeout of at least `GATEWAY_DOCX_TIMEOUT` (67 s) and a body limit of at
  least `GATEWAY_BODY_MAX` (128 MiB).
- `ALLOWED_HOSTS` lists the domains and IP addresses the site and the API answer to
  (`localhost,192.168.1.5,plan.example.com`; `*.example.com` for subdomains; `*` or `0.0.0.0` for any).
  Any other address gets an error page in the visitor's language (HTTP 421). The administrator can
  change this list in Administration → Network.
- `PUBLIC_APP_URL` is the public address of the site. `PUBLIC_API_URL` lists the addresses of the API in
  the order they are tried (empty: the site's own). `API_BASE_PATH` is the path of the API on all of them.
  The combinations, the fallback chain and what browsers require for cookies and CORS:
  [docs/environment.md](docs/environment.md).

## Accounts and passwords

| Account | Where it lives | What it can do |
|---|---|---|
| Administrator | `.env` (`ADMIN_*`), written to the database again at every start | Approve account requests, create accounts, edit their profiles and notes, set their passwords, freeze and unfreeze them, delete them (with all their data), download their plan as YAML; read the activity log and the table of IP addresses; trim the database; network, mail and backup settings. It has no plan, and its password can only be changed in `.env`. |
| Users | Database | See and edit **their own** plan, attach files, change their password, profile and language, read their own history. They cannot see other accounts. |

- **Registration** (`REGISTRATION_ENABLED`): from the sign-in page, people ask for an account with their
  given names, family names, date of birth, phone, e-mail, username and password. It works once the
  administrator approves it.
- **Usernames are the identity of an account and never change.** The ones people choose accept only
  `A-Z a-z 0-9 . _ -` (2 to 64 characters); the administrator and the accounts of `.env` may use any name
  that can be typed (up to 64 characters, no invisible characters, no double spaces).
- **Passwords chosen by users** must have at least 8 characters, an uppercase letter, a lowercase letter,
  a symbol, and at least 2 digits that are not all next to each other; they cannot start or end with a
  symbol, and cannot contain `\`, `(`, `)`, `/` or `` ` ``. These rules do **not** apply to the
  administrator nor to the passwords the administrator sets.
- Setting a password, freezing or deleting an account closes its open sessions. Deleting an account
  removes its plan, progress, files, tabs, tokens and sessions.

These rules are values in `src/shared/config/src/identity.ts`: change them there and rebuild.

## Plans and examples

- Every new account starts with an empty plan. *Add*, the right-click menus of the diagram and the
  calendar open the **node editor** (guided or advanced); a step's sheet changes its state, explains what
  blocks it and opens its requirements and next steps.
- **Priorities** are very high, high, normal (default) and low, on lines and steps (a step without its
  own priority inherits the line's).
- **Dates** may be relative and anchored to when a step was really completed (`TRAMITE.done + 5 bd`
  counts business days from the next day, with the plan's working days and holidays).
- **The file is `format: 0.8.3`** (described in [`src/data/README.md`](src/data/README.md), with its JSON
  Schema in `src/data/schema/`): `mode: full` replaces the plan, `mode: update` changes only what the file
  brings — **leaving something out never deletes it**; a deletion is an explicit `delete:` by uid and is
  confirmed one by one.
- **Limits:** 16,384 steps per file or part, 1,048,576 steps per plan (`PLAN_STEPS_MAX`, counting every
  step of `repeat`), 64 MiB of YAML per delivery (`MAX_UPLOAD_BYTES`, the sum of its parts) and a request
  body of at most 128 MiB at the gateway. Larger plans come as `<name>.part1.yaml`, `<name>.part2.yaml`…,
  each a valid YAML with its `part:` header and `end:` footer, uploaded together and checked as one plan.
- **Examples:** `src/data/examples/es/` has 14 plans in Spanish, `en/` 13 in English and `pt/` 13 in
  Portuguese (the same plans translated), each with the Word document the app generates for it
  (`prompt.docx`). *La marea inversa* exists only in Spanish and has no Word document (its original
  request is not known).

Command line tools (inside an API container):

```bash
docker compose exec backend node server.mjs check /app/data/examples/es/mudanza/tasks.yaml
docker compose exec backend node server.mjs check /app/data/examples/en/moving-house/tasks.yaml
docker compose exec backend node server.mjs uid 5                         # new 64-character identifiers
docker compose exec backend node server.mjs db:export > backup.json        # every table as JSON
docker compose exec -T backend node server.mjs db:import - < backup.json   # replaces the database contents
```

## Files attached to steps and lines

| Kind | Accepted | What happens to it |
|---|---|---|
| Photos | Camera or photo library (JPEG, PNG, WebP, AVIF…), up to 100 MiB | The browser removes its metadata, scales it to fit in 2048 × 2048 pixels keeping its proportions and converts it to WebP at quality 0.95; the server decodes and re-encodes it again, so nothing but the picture is kept. Stored up to 16 MiB. |
| PDF | `.pdf`, up to 32 MiB and 2000 pages | Opened by the server with pdf.js in a separate thread with limited time and memory: encrypted, broken or longer PDFs are rejected. The viewer draws its pages as images, so its scripts and forms never run. |
| Markdown, text | `.md`, `.txt`, up to 4 MiB | Must be text (UTF-8, no binary data). Markdown is displayed through a sanitizer (no HTML, no scripts). |

- Up to **32 files of each kind** per step and per line, each with a **square thumbnail**, a read-only
  viewer, a download button and a delete button.
- Each account has **10 GiB** (`STORAGE_QUOTA_MB`); from **9 GiB** (`STORAGE_WARN_MB`) the app warns.
- **Storage:** files go to an S3-compatible storage under
  `users/<account uid>/documents/<sha256>-<timestamp>.<ext>` (thumbnails under `…/thumbnails/`, avatars
  under `…/avatars/`), never to the database. By default it is the bundled `s3` service, which writes them
  as plain files to the `s3/` folder next to `.env`. To use AWS S3, Cloudflare R2, Backblaze B2, MinIO,
  Garage…, remove `s3` from `COMPOSE_PROFILES` and set the `S3_*` variables.

## Large plans

The diagram draws only what is around the view (a spatial index), in stages (line boxes, boxes, steps,
connections, titles, texts, thumbnails), while the view stays usable. From a few hundred steps the
layout itself is computed in short slices (about 12 ms each) that give the browser control back, with a
«Preparing the diagram…» chip meanwhile: the page never freezes long enough for the browser to offer
to close it. Far away, every step keeps one large, legible title.

## Shared links

From the share dialog a person creates a read-only link to some tabs, or to the whole plan, optionally
with an expiry date, and sees, copies and revokes the links already made. The link is
**`{PUBLIC_APP_URL}/shr/{token}`**, on the same host as the site: the gateway sends `/shr/` to the site,
which opens the read-only view, never lets search engines index it and never sends the token in a
`Referer`. Whoever opens a link sees only the lines of the tabs chosen; what those lines depend on in
other tabs appears only as anonymous steps. The server refuses every change through a link. A revoked
or expired link answers 410 at once (an unknown one 404).

## Backup

A separate `backup` service copies every **committed transaction**, in commit order, to a second
PostgreSQL (the bundled `db-backup` or an external one). It starts **off**: the administrator turns it
on in Administration → Backup (typing the name of the backup database), which makes one full copy;
after that only transactions are copied. The copy is rebuilt only by turning the backup off and on
again. Restores start from the same panel, with a preview of what they go back to. Stalls are retried
from the last checkpoint and, with a verified mail server, e-mailed to the administrator.

## Activity log

One rolling table: every account keeps its latest 700 actions (its own history in Settings), the
administration its latest 1000, and the administrator sees those together with the latest 200 of every
account. The three numbers are `ACTIVITY_LOG_USER_MAX`, `ACTIVITY_LOG_ADMIN_MAX` and
`ACTIVITY_LOG_ADMIN_PER_USER` in `.env`.

## Timeouts

Every reference timeout that covers a request or a transfer is 30 % longer in v0.8.3 (the gateway's
idle read 10 → 13 s, a request of the browser 20 → 26 s, an S3 request 30 → 39 s…), and the Word
documents get 65 s of generation. Values set in your `.env` are kept. The full inventory, the order of
the layers and what each variable does: [docs/timeouts.md](docs/timeouts.md).

## Security

- Every input is cleaned in the browser before it is sent and checked again in the API when it arrives
  (texts, keys, dates, YAML, files).
- Passwords are stored with bcrypt; sessions travel in an `HttpOnly` cookie, `SameSite=Lax` by default
  (`Secure` behind HTTPS), or as a Bearer token when the app uses an address of the API on another
  origin; a change made with the cookie from a foreign origin is refused (CSRF); CORS gives credentials
  only to exact origins; sign-in, registration and password changes are rate limited at the gateway and
  in the API.
- The API and the database are not reachable from outside: only through the gateway, which signs every
  request with its key. An address of the API is used only after it proves it is this installation.
- The site sends a strict Content Security Policy, everything is served from the server itself (no
  CDNs), and only the allowed hosts are answered.
- `.env` and `example.env` never enter an image (see `src/.dockerignore`), and `.env` never enters the
  repository (`.gitignore`); the site and the gateway receive none of its passwords. In Swarm the
  passwords are Docker secrets (`NAME_FILE`).
- The production images contain no source code and no development tools. Packages with critical
  vulnerabilities are not allowed in them (`npm audit --omit=dev`).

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
npm run docs            # regenerates data/examples/<language>/*/prompt.docx
npm run dev:backend     # API with reload (needs a database: see the DB_* variables)
npm run dev:app         # site with Vite (DEV_API_URL and DEV_GATEWAY_KEY point it to the API)
```

- Each container has its folder and `Dockerfile` under `src/` (`app/`, `backend/`, `gateway/`, `s3/`);
  the build context is always `src/`.
- `backend/` builds into one bundle (`dist/server.mjs`) plus three runtime packages (`sharp`,
  `@napi-rs/canvas`, `pdfjs-dist`); `app/` builds a static site served by a dependency-free Node server
  (`app/serve/server.mjs`).
- Tests of every kind, the barrier of the Dockerfiles and how to add tests:
  [docs/testing.md](docs/testing.md). The HTTP API for other clients: [docs/api/README.md](docs/api/README.md)
  and `src/backend/openapi/openapi.yaml`.

## Documentation

| Document | Contents |
|---|---|
| [docs/operation.md](docs/operation.md) | install, operate, update, roll back, back up |
| [docs/environment.md](docs/environment.md) | every setting, the public addresses, the fallback chain, the API path |
| [docs/timeouts.md](docs/timeouts.md) | every timeout and the order of the layers |
| [docs/swarm.md](docs/swarm.md) | several hosts with Docker Swarm and secrets |
| [docs/api/README.md](docs/api/README.md) | connecting another client to the API |
| [docs/pwa.md](docs/pwa.md), [docs/push.md](docs/push.md) | the installed app and the reminders |
| [docs/testing.md](docs/testing.md) | the tests and the barrier of the images |
| [docs/s3-folder.md](docs/s3-folder.md) | the `s3/` folder of the bundled storage |
| [src/data/README.md](src/data/README.md) | the YAML format (`format: 0.8.3`) and the examples |
| [docs/v0.8.3/](docs/v0.8.3/REPORT.md) | the report and the traceability of this version |
