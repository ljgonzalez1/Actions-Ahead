# Action Plan

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/banner-dark.svg">
    <img src="assets/banner-light.svg" width="100%" alt="A plan drawn as a map: two lines of steps leave the start together, one step waits for a step of the other line, and both lines meet at the goal">
  </picture>
</p>

A self-hosted web application to plan and follow what has to happen — a move, a renovation, an
application, a launch — drawn as a **map of lines and steps**, like a metro map. Each *line* is an
area of the plan (Paperwork, Home, Family…) with its own colour, goal and priority; each *step* is a
task, a wait, a decision, a milestone, a document or an uncertainty, connected to the steps it
depends on. The same plan is also a **Kanban**, a **board by line**, a **calendar** and a **list of
the next steps**, on a computer or a phone, with or without a connection.

It runs on your own server with Docker Compose (one host) or Docker Swarm (several hosts): an nginx
gateway, a React PWA, a Fastify API, PostgreSQL 18 and an S3-compatible storage. Every image runs its
own lint, type check and tests while it is built: a failing check produces no image.

## ✨ What it does

- **A map of the plan.** Lines and steps with static tracks, readable titles from far away, menus on
  steps, lines, connections and the background (right click, long press or Shift+F10), several steps
  completed at once, nested boxes and a PNG export. Large plans are laid out in short slices, so the
  page never freezes.
- **Four more views of the same plan.** An automatic **Kanban** (To do · Doing · Done, drag and drop or
  keyboard), a **board** with one column per line, a **calendar** (month, week and list; a week strip
  on phones) and the **next steps**, plus a **search** over titles, lines, tags, descriptions and
  attachment names.
- **States with reasons.** Pending, doing, done, cancelled and failed, with their history. Forcing a
  state shows the rule it would break and asks for a confirmation the server checks again.
- **Dates that follow reality.** Windows, ranges and series; dates anchored to when a step was really
  done (`PERMIT.done + 5 bd` counts business days with the plan's working days and holidays); a step
  can start one hour after another is done and must happen within four hours, or within a week.
- **Short identifiers for every step**, given automatically (or by the assistant that writes the
  plan), so a step can be named in a request without its long unique id.
- **Edit in the app** with a guided or an advanced editor, the same rules in both, and every change
  confirmed by the server in time: nothing is applied twice and a failed edit can be sent again.
- **Plans written with an AI**, as YAML files, with a Word document that tells the assistant exactly
  what to do (see [🤖 Plans written with an AI](#-plans-written-with-an-ai)).
- **A guided tour and an optional practice.** The first sign-in shows a short tour; right after it,
  an optional practice builds a small plan of two lines step by step (a step that waits for the other
  line, one that starts an hour after another and has four hours to happen, one with a week). Both can
  be repeated from Settings.
- **Without a connection.** The whole app, a copy of the plan and the thumbnails of its files stay on
  the device: it opens, reloads and navigates offline, installed or in the browser. Changes made
  offline are sent when the server is back, in order. Original files are not kept on the device: they
  open online.
- **Files** (photos, PDF, Markdown and text) on steps and lines, with thumbnails and safe viewers,
  kept in S3-compatible storage.
- **Tabs, shared links and notes.** Tabs group lines by topic; read-only links show some tabs and
  update live; notes apart from the plan can be archived and restored.
- **Accounts and administration.** Every user has their own plan. The administrator manages accounts
  (requests, approval, freezing, deletion), the network settings, the mail server, the backup, the
  activity log and the storage, and receives an e-mail when something important breaks.
- **Errors handled with care.** Every error is logged; the person sees a clear message with the
  technical details one click away; important and critical errors are e-mailed to the administrator,
  at most ten a day (the last one of the day says so).
- **Languages.** Español, English (British), Português (Brazil), Français (Canada) and «Other
  languages» in American English; 12- or 24-hour times; light, dark or the device's theme.
- **Installs as an app** (PWA) with light and dark icons and reminders (push notifications).

## 📸 Screenshots

A small plan (a family moving house) in each view. The pictures follow the theme of your GitHub.

<table>
  <tr>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="assets/screens/diagram-desktop-dark.webp"><img src="assets/screens/diagram-desktop-light.webp" alt="The diagram: lines of steps from the start to the goal"></picture><p align="center"><b>Diagram</b></p></td>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="assets/screens/kanban-desktop-dark.webp"><img src="assets/screens/kanban-desktop-light.webp" alt="The Kanban: To do, Doing and Done"></picture><p align="center"><b>Kanban</b></p></td>
  </tr>
  <tr>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="assets/screens/calendar-desktop-dark.webp"><img src="assets/screens/calendar-desktop-light.webp" alt="The calendar of the plan"></picture><p align="center"><b>Calendar</b></p></td>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="assets/screens/list-desktop-dark.webp"><img src="assets/screens/list-desktop-light.webp" alt="The list of the next steps next to the diagram"></picture><p align="center"><b>Next steps</b></p></td>
  </tr>
</table>

<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset="assets/screens/diagram-mobile-dark.webp"><img src="assets/screens/diagram-mobile-light.webp" width="22%" alt="The diagram on a phone"></picture>
  <picture><source media="(prefers-color-scheme: dark)" srcset="assets/screens/kanban-mobile-dark.webp"><img src="assets/screens/kanban-mobile-light.webp" width="22%" alt="The Kanban on a phone"></picture>
  <picture><source media="(prefers-color-scheme: dark)" srcset="assets/screens/calendar-mobile-dark.webp"><img src="assets/screens/calendar-mobile-light.webp" width="22%" alt="The calendar on a phone"></picture>
  <picture><source media="(prefers-color-scheme: dark)" srcset="assets/screens/list-mobile-dark.webp"><img src="assets/screens/list-mobile-light.webp" width="22%" alt="The next steps on a phone"></picture>
</p>

## 🤖 Plans written with an AI

A plan is a YAML file (`tasks.yaml`, described in [docs/format.md](docs/format.md), with its JSON
Schema in [schema/tasks.schema.json](schema/tasks.schema.json)). Nobody has to write it by hand:

1. In the app, the **robot button** downloads a Word document for what you want: a new plan, or
   changes to the current one. It holds your request, the rules of the format and, for changes, the
   whole current plan.
2. Give that document to an assistant that can return files: **Claude**, **ChatGPT** (a paid plan,
   with medium or high thinking) or **Gemini**. It answers with the `.yaml` file.
3. Upload the file in the app (**Options → Upload a YAML**): every change is shown before it is
   applied, and deletions are confirmed one by one.

If the assistant writes the plan as text instead of a file, paste it into Notepad (or any plain
text editor), save it as `plan.yaml` and upload that file. The name does not matter; it must end in
`.yaml` or `.yml`.

The [examples](examples/) hold real plans in Spanish, English and Portuguese, each with the Word
document the app generates for it (`prompt.docx`).

## 🧭 How it fits together

```
browser ──► (your TLS proxy / balancer) ──► gateway ×1–2 (nginx, HOST_PORT)
                                              ├── /, /shr/{token} ──────► app ×APP_REPLICAS          the site and the PWA
                                              └── API_BASE_PATH (/api/) ─► backend ×BACKEND_REPLICAS ──► db (PostgreSQL 18)
                                                                             │                       └► db-backup (backup service)
                                                                             └──────────────────────► s3 (versitygw) ──► ./s3
```

- **gateway** is the only service with a published port. It balances the instances of `app` and
  `backend`, limits the request rate per address, refuses bodies over `GATEWAY_BODY_MAX`, replaces the
  client's `X-Forwarded-For` with the real address and signs every request for the API.
- **app** and **backend** live in an internal network; the database and the storage are in two more
  internal networks that only the API reaches.
- **migrate** runs once before the API: schema, secrets, administrator, first user, gateway key and
  bucket. Then the API instances start, and the gateway last.
- **Nothing is kept on the disk of an instance**: sessions, revisions, results of changes and shared
  links live in PostgreSQL, files in S3. Any instance answers any request.

## 🚀 Deployment

### 📋 Before you start

- Docker Engine with Compose v2.20 or newer (BuildKit), and about 6 GB free for the build.
- A machine with at least 2 CPU cores and 4 GB of memory (the images run their tests while they are
  built).

> **Golden rules**
> 1. **Keep your own copy of `.env`** somewhere safe and let only its owner read it (`chmod 600 .env`).
>    It holds the administrator password, the database passwords and the storage keys. It is in
>    `.gitignore`: never commit it, never share it.
> 2. **Never run `docker compose down -v`.** The `-v` option deletes the volumes: the database with
>    every plan, account and progress. `docker compose down` (without `-v`) is safe.
> 3. **Never delete the `s3/` folder.** It holds every photo and document. Back it up together with
>    the database.

### 🏁 Quick start

1. Create the settings and fill them in:

   ```bash
   cp example.env .env && chmod 600 .env
   ```

   Replace every `change-this…` value (`ADMIN_PASSWORD`, `INITIAL_USER_PASSWORD`, `DB_PASSWORD`,
   `S3_SECRET_KEY`, `BACKUP_DB_PASSWORD`) and set `ADMIN_USERNAME`, `INITIAL_USER_USERNAME`,
   `ALLOWED_HOSTS`, `PUBLIC_APP_URL` and `TZ`. Leave `JWT_SECRET`, `GATEWAY_SECRET`, `SECRETS_KEY` and
   the VAPID keys empty: they are generated once at the first start.
2. Build and start everything (lint, type check and tests run inside the build):

   ```bash
   docker compose up -d --build
   docker compose ps          # gateway, app and backend healthy; migrate exited (0)
   ```

3. Check `curl -fsS http://localhost:8080/api/health` (`"db":"up","storage":"up"`), then open
   `http://localhost:8080` (or your `HOST_PORT`, or `PUBLIC_APP_URL` behind your proxy). Sign in as the
   administrator to create or approve accounts, or as the first user.
4. Optionally free the build space: `docker builder prune -f`.

To stop: `docker compose down` (**never** with `-v`). Updating, rolling back and backups:
[docs/operation.md](docs/operation.md). Several hosts: [docs/swarm.md](docs/swarm.md).

### 🔑 Settings

[`example.env`](example.env) explains every variable in one block: what it does, who reads it and
when, its default (or `REQUIRED`) and examples. Your `.env` is a copy of it with your values, in the
same shape. The complete table of settings is in [docs/environment.md](docs/environment.md).

| In both files | Means |
| --- | --- |
| `NAME=value` | a setting of this installation |
| `# NAME=value` | an optional setting that is off; the line shows its default |
| `## …` | documentation, never read; `##     NAME=value` lines are examples |
| `### …` | the titles of the sections |

Everything that does not depend on the installation (sizes, limits, rules, colours, timings) lives in
`src/shared/config/src/`: change it there and rebuild.

### 🐳 Base images

Every container runs on **Alpine Linux** by default; a Debian or Ubuntu «slim» variant works too.
Each base image is one variable of `.env` (empty = the recommended one): `APP_NODE_BUILD_IMAGE`,
`APP_NODE_RUNTIME_IMAGE`, `BACKEND_NODE_BUILD_IMAGE`, `BACKEND_NODE_RUNTIME_IMAGE`,
`GATEWAY_NGINX_IMAGE`, `S3_VERSITYGW_IMAGE`, `POSTGRES_COMPOSE_IMAGE` and
`BACKUP_POSTGRES_COMPOSE_IMAGE`. The Dockerfiles detect the package manager of the image (apk,
apt-get, dnf, microdnf, yum or zypper) and install only what it lacks. When Docker Hub limits the
downloads, a mirror of the same image works (for example `mirror.gcr.io/library/node:…`). Behind a
proxy that inspects TLS, `BUILD_CA_FILE` gives the build the authority of that proxy for the
downloads of npm and of the system packages (a build secret: it never stays in an image).

### 🌐 Addresses, proxies and HTTPS

- Terminate TLS in a proxy in front of the gateway (Nginx Proxy Manager, Caddy, a load balancer,
  Cloudflare), forward everything to `HOST_PORT`, send `X-Forwarded-Proto: https` and list that proxy
  in `TRUSTED_PROXIES`. Give it a timeout of at least `GATEWAY_DOCX_TIMEOUT` and a body limit of at
  least `GATEWAY_BODY_MAX` (128 MiB).
- `ALLOWED_HOSTS` lists the domains and addresses the site and the API answer to
  (`localhost,192.168.1.5,plan.example.com`; `*.example.com` for subdomains). Any other address gets
  an error page in the visitor's language.
- `PUBLIC_APP_URL` is the public address of the site; `PUBLIC_API_URL` lists the addresses of the API
  in the order they are tried; `API_BASE_PATH` is its path. The combinations and what browsers require:
  [docs/environment.md](docs/environment.md).

### 👥 Accounts and passwords

| Account | Where it lives | What it can do |
|---|---|---|
| Administrator | `.env` (`ADMIN_*`), written to the database at every start | Approve requests, create, freeze and delete accounts, set their passwords, download their plan; activity log, network, mail, error e-mails and backup settings. It has no plan. |
| Users | The database | Their own plan, files, password, profile and language. They never see other accounts. |

- **Requests for an account** (`REGISTRATION_ENABLED`) are free and appear only when the mail server
  is set up and verified, so the person can be told when the account is approved.
- **Passwords chosen by users** have at least 8 characters with upper and lower case, a symbol and two
  digits that are not all together; the rules live in `src/shared/config/src/identity.ts`.
- Setting a password, freezing or deleting an account closes its sessions; deleting an account
  removes its plan, files and history.

### 📧 E-mail and error reports

The mail server is configured, tested and verified in **Administration → Mail**. With it, the app
sends account e-mails, password recovery, backup alerts and **error reports**: every error is logged,
and important or critical ones (a crash of the app, a failure of the server) are e-mailed to the
administrator with every detail, at most `ERROR_MAIL_DAILY_MAX` a day (10 by default; the
administration can change the number). The last e-mail allowed in a day says it is the last one.

### 💾 Backup and updates

A separate `backup` service copies every committed transaction, in commit order, to a second
PostgreSQL (the bundled `db-backup` or an external one). It starts **off**; the administrator turns it
on in Administration → Backup. Restores start from the same panel. Updating and rolling back:
[docs/operation.md](docs/operation.md).

### 🔒 Security

- Every input is cleaned in the browser and checked again by the API (texts, keys, dates, YAML,
  files); photos are re-encoded, PDFs are opened in an isolated worker and shown as images.
- Passwords are stored with bcrypt; sessions travel in an `HttpOnly` cookie (or a Bearer token for an
  API on another origin); CSRF and CORS are enforced; sign-in and registration are rate limited.
- The API and the database are reachable only through the gateway, which signs every request.
- The site sends a strict Content Security Policy and loads nothing from third parties.
- `.env` never enters an image or the repository; in Swarm the passwords are Docker secrets.
- The production images contain no source code and no development tools.

## 🔧 Development

### 📁 Repository layout

```
Action-Plan/
├── README.md, LICENSE   this file and the MIT licence
├── compose.yml          one host: gateway, app, backend, migrate, s3, db, backup, db-backup
├── stack.yml            the same for Docker Swarm
├── example.env          every setting explained, with examples: copy it to .env
├── assets/              the banner and the screenshots of this README
├── docs/                operation, environment, timeouts, Swarm, PWA, push, tests, API, format
├── examples/            example plans in es/, en/ and pt/, each with its prompt.docx
├── schema/              the JSON Schema of tasks.yaml
├── s3/                  your files (written at run time by the s3 service)        ← back it up
├── .github/workflows/   the quality gates of every push
└── src/                 the npm workspace (run npm commands here)
    ├── app/             the site: React + Vite, PWA        (Dockerfile, serve/, e2e/)
    ├── backend/         the API: Fastify + Kysely          (Dockerfile, openapi/, test-docker/)
    ├── gateway/         nginx                              (Dockerfile, templates)
    ├── s3/              the bundled S3 storage, versitygw  (Dockerfile)
    ├── shared/config    every tunable value
    ├── shared/i18n      the messages of every language
    ├── shared/core      the plan format, engine, layout and sanitizers
    ├── docker/          helpers of the Dockerfiles (packages per image, privileges, health)
    ├── qa/              the Docker QA, the image smoke test and the build-gate proof
    └── scripts/         version, documentation, lint and coverage checks
```

### 💻 Everyday commands

```bash
cd src
npm ci --no-audit --no-fund --ignore-scripts   # every workspace (Node.js 24 or newer)
npm run lint            # oxlint (TypeScript and JavaScript) and the shell scripts
npm run typecheck       # TypeScript 7 in every workspace
npm test                # unit and integration tests of every workspace, and of the scripts
npm run coverage        # the same with coverage, checked against its floors (evidence in coverage/)
npm run check           # versions, links and anchors of the docs, the settings reference
npm run qa              # all of the above
npm run dev:backend     # the API with reload (needs a database: see the DB_* variables)
npm run dev:app         # the site with Vite
npm run schema          # regenerates schema/tasks.schema.json and the field reference of docs/format.md
npm run docs            # regenerates examples/<language>/*/prompt.docx
npm run docs:env        # regenerates the table of settings of docs/environment.md from example.env
npm run version:set -- 1.2.3   # the version lives only in src/package.json; this updates its copies
```

### 🧪 Tests, coverage and QA

The checks run in three places (details in [docs/testing.md](docs/testing.md)):

| Where | Command | What runs |
|---|---|---|
| Your machine | `npm run qa` | lint, type check, every unit and integration test (PostgreSQL in memory with PGlite, an SMTP sink, jsdom for the interface), coverage with floors, docs and versions |
| Your machine, with Docker | `npm run qa:docker` | the application **from its sources** (no production image is built) on two real PostgreSQL servers, real S3 storage, an SMTP server, two API instances, the site and the nginx gateway; then Chromium, Firefox and WebKit, and the smoke checks. `--unit` also runs the whole unit suite inside the Alpine image |
| Image builds | `docker compose build` | each Dockerfile runs lint, type check and the tests of its code (no coverage, nothing that needs Docker); a failure stops the build |

More: `npm run qa:images` (smoke test of the final images), `npm run qa:e2e` (browser tests against
the final images), `npm run qa:build-gates` (proof that a lint error, a type error or a failing test
stops the builds) and `npm run screenshots` (the pictures of this README and of the landing page).

> **Local lint, tests, coverage and QA need at least 2 CPU cores and 4 GB of memory** (the tests run
> two workers; the Docker QA starts about ten containers).

### 🐧 Packages for an Alpine workstation

On Alpine Linux 3.23 these packages run every local check (`npm run qa`):

```bash
doas apk add nodejs npm icu-data-full tzdata git
```

- `icu-data-full`: the date and number formats of every language (Alpine installs only English by
  default, and the tests format dates in Spanish, French and Portuguese).
- `tzdata`: the time zones the tests use.

For the Docker QA, the image builds and the browser tests (`npm run qa:docker`, `qa:images`,
`qa:e2e`):

```bash
doas apk add docker docker-cli-compose docker-cli-buildx
doas rc-update add docker default && doas service docker start
doas addgroup "$USER" docker      # then sign in again
```

Optional: `shellcheck` (community repository) makes `npm run lint` also run ShellCheck on the shell
scripts (CI requires it with `SHELLCHECK=required`), and `python3` runs one more test (the uid
generator that the Word documents give an assistant). No browser is needed on the machine: the
browser tests run in the Playwright image.

## 📚 Documentation

| Document | Contents |
|---|---|
| [docs/operation.md](docs/operation.md) | install, operate, update, roll back, back up |
| [docs/environment.md](docs/environment.md) | every setting, the public addresses, the fallback chain, the API path |
| [docs/timeouts.md](docs/timeouts.md) | every timeout and the order of the layers |
| [docs/swarm.md](docs/swarm.md) | several hosts with Docker Swarm and secrets |
| [docs/format.md](docs/format.md) | the plan format (`tasks.yaml`) and every field |
| [docs/api/README.md](docs/api/README.md) | connecting another client to the API |
| [docs/pwa.md](docs/pwa.md), [docs/push.md](docs/push.md) | the installed app and the reminders |
| [docs/testing.md](docs/testing.md) | the tests, the Docker QA and the barrier of the images |
| [docs/s3-folder.md](docs/s3-folder.md) | the `s3/` folder of the bundled storage |
| [docs/design/report.md](docs/design/report.md) | the design report and its traceability |

## 📄 License

Action Plan is free software under the [MIT License](/LICENSE).
