# Action Plan

A web application to follow personal or team plans as a **diagram of lines and steps**, like a metro map. Each *line* is an area of the plan (Documents, Health, Trip…) with its own colour, goal and priority; each *step* is a task, a wait, a decision, a milestone, a document or an uncertainty, connected to the steps it depends on. *Tabs* group lines by topic.

- **Accounts.** Every user has their own plan. The **administrator** (defined in `.env`) manages the accounts and nothing else: requests from the registration form, approval, freezing, deletion, an activity log, the table of IP addresses and database trimming. It has no plan.
- **Edit in the app.** A short wizard adds lines and steps; a step's sheet edits, moves, shares, connects or deletes it; a line's menu changes its priority and tabs, archives, cancels or deletes it. Steps can have an optional **checklist** (sub-items up to four levels, reordered by dragging; the step cannot be completed while items are left) and descriptions in **Markdown** (always sanitized). Every change is checked by the server and must be **confirmed by it in time** (2 s for small changes, 30 s for large ones, configurable); a late or lost answer is asked about instead of guessed (see [Timeouts](#timeouts-and-changes-that-can-be-asked-about)), so nothing is applied twice or silently lost. Without connection the plan can be read but not changed, and small notices say when the connection was lost and recovered.
- **Views.** Diagram (START at the top, lines that never overlap, cards that widen when many tracks meet them, tooltips with the full title and description after the mouse rests 1–2 s, a **PNG picture** of the whole diagram), board, calendar (with toggles to show or hide what is pending or upcoming, in progress, late, done, definitively blocked, cancelled and failed) and lists, with the same features on phones, tablets and computers. Countdowns (days, hours, minutes) to the start and the end of every step. Steps can carry **tags**, and the list of steps filters by text and by tag. Large plans stay fluid (see [Large plans](#large-plans)).
- **Tabs** group lines by topic; every tab has a *Lines* button that adds any existing line to it (archived lines at the end of the list).
- **Or upload a file.** A `tasks.yaml` (format 5, strict English keys) can replace the whole plan or only some of its lines; it can also be downloaded at any time. It is cleaned, checked and previewed before it is applied, and the previous plan is kept as a backup. **What is done lives in the file too** (`state` of each step), and the app warns when that progress makes no sense (a step done before what it requires, a step of an option that was not chosen…), saying how to fix it.
- **Files.** Photos and PDF, Markdown or text documents can be attached to any step **and to any line**, with square thumbnails and read-only viewers. They are kept in an **S3-compatible storage** (a bundled server that writes plain files to the `s3/` folder, or your own S3). Everything is sanitized in the browser *and* in the server.
- **Compact on every screen**, readable at 720p: five **text** sizes and five **interface** sizes, chosen separately for phones and for computers (with a preview of the real screen) and saved in the account.
- **Shared links.** A read-only link to some tabs of the plan (or all of it), that updates live, can expire and can be revoked at any time; it never shows anything of the other tabs (see [Shared links](#shared-links)).
- **Notes.** Several plain-text notes of each person, apart from the plan (replacing or changing the plan never touches them), saved with the floppy-disk button or Ctrl/⌘ S.
- **A guided start.** The first time, after the language, the sizes are chosen with previews and a short tutorial shows the parts of the screen (it can be seen again from Settings or the account menu).
- **E-mails about accounts** (when an SMTP2Go account is configured): the request was received, the account was approved, the administrator created an account (see [E-mails](#e-mails-smtp2go)).
- **Several devices.** Every open session asks for the changes made elsewhere at least every 30 seconds (and when it comes back to the screen, or with the refresh button); a change that conflicts with a newer one is refused and the app offers to reload.
- **Thirteen interface locales**, detected automatically and remembered per account; times in 12 or 24 hours as each person prefers (or as the device does). The document for AI assistants is written in the same language.
- **Installs as an app** (PWA) with an icon that matches the device theme; light (off-white) and dark (dark grey) themes that follow the device live. **Reminders** (push notifications), and **confetti** every time a line is completed.

> **Three golden rules**
> 1. **Keep your own copy of `.env`** somewhere safe. It holds the administrator password, the database password and the storage keys; do not overwrite it when you update the application, and let only the owner of the server read it (`chmod 600 .env`).
> 2. **Never run `docker compose down -v`.** The `-v` option deletes the volumes, which means the database with every plan, every account and all the progress. `docker compose down` (without `-v`) is safe.
> 3. **Never delete the `s3/` folder.** It holds every photo and document (it is a folder of this computer, not a Docker volume). Back it up together with the database.

---

## Contents

```
Action_Plan/
├── .env                  settings shared by every service: accounts, database, storage, domain…  ← edit it
├── compose.yaml          services: gateway, web, api, migrate, the database and s3
├── gateway/              nginx, the only published port (Dockerfile, configuration)
├── api/                  the API: Fastify + Kysely (Dockerfile, source, tests)
├── web/                  the site: React + Vite + Tailwind, PWA (Dockerfile, source, tests)
├── storage/              the bundled S3-compatible server: Versity S3 Gateway (Dockerfile, entrypoint)
├── s3/                   your files: one plain file per photo or document (run time)  ← back it up
├── shared/
│   ├── config/           every tunable value (limits, sizes, rules, timings, colours…)
│   ├── i18n/             one messages file per language
│   └── core/             plan format, engine, layout and sanitizers (browser and server)
└── data/                 your data folder (mounted in the API containers)
    ├── README.md         manual of the tasks.yaml format
    ├── examples/         six complete example plans (in Spanish), each with its prompt.docx
    ├── schema/           JSON Schema of tasks.yaml (autocompletion in editors)
    ├── tasks.<user>.yaml backup of each user's plan, rewritten after every change (run time)
    └── trash/            backups of deleted accounts (run time)
```

## How it fits together

```
browser ──► gateway (nginx, HOST_PORT) ──► web ×WEB_REPLICAS   site and PWA files
                    │
                    └── /api/ ──────────► api ×API_REPLICAS ──► database (PostgreSQL · MySQL · MariaDB)
                                                │
                                                ├──► s3 (S3-compatible storage) ──► s3/ (photos and documents)
                                                └──► data/ (YAML backups)
```

- **gateway** is the only service with a published port. It balances the requests among the instances of `web` and `api`, limits the request rate per address (sign-in more strictly), refuses oversized requests, never serves hidden or secret files (`.env`, keys, backups…), and replaces the client's `X-Forwarded-For` with the real address.
- **web** and **api** live in an internal network with no way out; the database lives in another internal network that only the API reaches, and so does the storage (`s3`, in a third one). The API also has an outgoing network for push notifications (and an external database or S3, if you use them).
- **The API only answers the gateway.** The gateway adds a secret header to every request; the API refuses requests without it, and refuses to start without the key. The key comes from `GATEWAY_SECRET` or, when it is empty, from a file that `migrate` writes in a volume shared only with the gateway.
- **migrate** runs once before the API: migrations, secrets, the administrator, the first user and the gateway key; it also waits for the storage and creates its bucket. Then the API instances start, and the gateway last.
- **s3** is [Versity S3 Gateway](https://github.com/versity/versitygw) (Apache-2.0) with its POSIX backend: every object is an ordinary file under `s3/buckets/<bucket>/`, its metadata under `s3/meta/`. You can copy, back up or inspect the folder with any tool; files are never stored in the database.
- The containers run with read-only file systems and without root (the API and the storage start as root only to adapt to the owner of `data/` and `s3/`, then drop it); the passwords of `.env` only reach the API, `migrate` and (its own keys) the storage.

## Quick start (Docker)

1. Install Docker with Compose v2.20 or newer.
2. Open `.env` and change at least:
   - `ADMIN_USERNAME` and `ADMIN_PASSWORD`: the account that manages users.
   - `INITIAL_USER_USERNAME` and `INITIAL_USER_PASSWORD` (and its profile, optional): a first user, created on the first start.
   - `DB_PASSWORD`: password of the bundled PostgreSQL database.
   - `S3_ACCESS_KEY` and `S3_SECRET_KEY`: the keys of the bundled storage (any two values without spaces).
   - `ALLOWED_HOSTS`: the addresses the site answers to (see below), and `PUBLIC_URL`.
   - `TZ`: your time zone.

   Every variable of `.env` has a commented example next to it.

   Then protect it: `chmod 600 .env`.
3. Build and start everything:

   ```bash
   docker compose up -d --build
   ```

   Every image runs the tests of the project while it is built: when a test fails, the image is not built.
4. Open `http://localhost:8080` (or the `HOST_PORT` you chose). Sign in as the administrator to create or approve accounts, or as a user to see their plan.
5. Optionally, free the space taken by the build (the build stages and their cache; the images in use are kept):

   ```bash
   docker builder prune -f
   docker image prune -f --filter label=org.action-plan.stage=build
   ```

The first time an account signs in, a window offers Español, English and Português (with the flags of Spain, the United Kingdom and Portugal), more languages and variants folded below, and *Other languages*, which continues in English. Then a second window chooses the text and interface sizes, with a preview of a phone and of a computer (the space taken by the system and browser bars is subtracted), and a short tutorial follows. Everything can be changed later in Settings.

To stop: `docker compose down` (never with `-v`). To update to a new version: replace every file **except `.env`, `data/` and `s3/`**, then run `docker compose up -d --build` again. The image tags (`IMAGE_TAG`) and the base images are pinned to exact versions. **Version 7 updates a version 6 installation in place**: `migrate` adds its tables (changes that can be asked about, notes, shared links) and columns, and keeps accounts, plans, progress, sessions and files. Add the new variables of `.env` (shared links, e-mail, `PLAN_STEPS_MAX`, `GATEWAY_PROXY_TIMEOUT`, `OPS_*`) to your own copy; empty values keep those features off or at their defaults. A `.env` of version 6 keeps its own values, so change these in your copy:

| Variable | In a version 6 `.env` | Version 7 | Why |
|---|---|---|---|
| `IMAGE_TAG` | `6` | `7` | Otherwise the new images are built with the old tag |
| `MAX_UPLOAD_KB` | `2048` (KiB, 2 MiB) | `64000` (kB, 64 MB) | Now in kilobytes of 1000 bytes: `2048` would mean 2,048,000 bytes |
| `GATEWAY_BODY_MAX` | `48m` (48 MiB) | `128000000` (128 MB) | Must stay above the largest plan and photo |
| `STORAGE_QUOTA_MB` / `STORAGE_WARN_MB` | `5120` / `4608` | `10240` / `9216` | Space per account (5 → 10 GiB) |

Version 6 started from a new installation (no data from version 5).

## Instances, HTTPS and proxies

- `API_REPLICAS` and `WEB_REPLICAS` (1 by default) set how many instances run behind the gateway; one of each is enough, more only add capacity. All of them share the database and the storage, so any instance can answer any request.
- For HTTPS, put a TLS terminator (Caddy, Traefik, a cloud load balancer…) in front of the gateway's port and list its address in `TRUSTED_PROXIES`: the gateway then believes its `X-Forwarded-For`, and sessions get `Secure` cookies when it says the visit came over HTTPS.
- `GATEWAY_BODY_MAX` is the largest request accepted, in bytes (128000000 = 128 MB by default: twice the largest plan, 64 MB, plus room; photos of up to 100 MiB are accepted before they are reduced).

## Timeouts and changes that can be asked about

The gateway waits at most `GATEWAY_PROXY_TIMEOUT` (10 s) between two reads or writes of a request (`proxy_read_timeout` and `proxy_send_timeout`): a pause limit, not a limit of the whole request. A change that takes longer never depends on it:

1. Every change of the plan, its files and the preferences carries an identifier (`X-Op-Id`). The API registers it, and the transaction that writes the change marks it as applied in the same commit.
2. A change still running after `OPS_EARLY_REPLY_MS` (8 s) is answered «in progress» (202) and carries on; its answer is kept.
3. The browser waits for the answer up to the confirmation time (`ACK_MINOR_MS` 2 s, `ACK_MAJOR_MS` 30 s). After that, or as soon as the answer is «in progress» or lost (a 504 of a proxy, a cut connection), it asks `GET /api/ops/<id>` every `OPS_POLL_MS` (1 s) for `OPS_POLL_WINDOW_MS` (10 s) more and uses the real result. A request the API never received is sent again with the same identifier: the API never applies one identifier twice.
4. The API gives a change its confirmation time plus `OPS_FLEX_MS` (10 s): past that it fails and is rolled back.
5. When the window ends without a result, the browser gives the change up (`POST /api/ops/<id>/abandon`): if it was applied in the meantime, its confirmation is recovered and nothing is undone; otherwise it is marked so it is never applied, and the person is told it was not made. If even that gets no answer, it is settled when the connection comes back.

A 504 can come from a proxy (an HTML page) or from the API (JSON with `code: ack-timeout`, the change was rolled back): the browser tells them apart, and the API logs «in progress» answers. A proxy in front of the gateway that cannot be changed may cut earlier: keep `OPS_EARLY_REPLY_MS` below its timeout.

The app also checks the connection with a very light request (`GET /api/ping`, 204, no session or database) when nothing else was heard for 5 s. After 30 s without any answer it shows «Lost connection with the server», and «Connection with the server recovered» when it comes back (then it settles the changes whose answer was lost and fetches what changed elsewhere).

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

From the share dialog (the account menu, a tab's menu, or Settings) a person creates a read-only link to some tabs, or to the whole plan, optionally with an expiry date, and sees, copies and revokes the links already made. The link is a 16-character token of lowercase letters and digits:

- With `SHARE_BASE_URL` set, the link is `SHARE_BASE_URL/<token>` (for example `https://ver.example.com/k3v9x0q2m7a1b5c8`).
- Empty, it is `https://SHARE_SUBDOMAIN.<the address the app was opened on>/<token>` (`SHARE_SUBDOMAIN` is `sub` by default).

That address must reach this site too: a DNS record, an entry in `ALLOWED_HOSTS` (for example `*.example.com`, or the exact name) and, if there is a proxy or TLS terminator in front of the gateway, a rule that forwards it. The gateway and the API answer it like the app's own address.

Whoever opens a link sees only the lines of the tabs chosen (diagram, simplified calendar, live updates). What those lines depend on in other tabs appears only as anonymous steps «from another tab», with their state and the dates that come from them; their titles, keys and lines never leave the server. The server refuses every change through a link. Revoking a link, or its expiry, closes views that are already open at their next update.

## E-mails (SMTP2Go)

With `SMTP_USERNAME` empty, no e-mail is sent (everything else works). With an [SMTP2Go](https://www.smtp2go.com) SMTP user configured, the API sends:

- to a person who asks for an account, that the request was received (and to `ADMIN_EMAIL`, that there is a new request);
- to that person, when the administrator approves it, with the link to sign in;
- to a person the administrator creates an account for (when it has an e-mail address), in the administrator's language. Passwords are never sent.

| Variable | Meaning |
|---|---|
| `SMTP_HOST`, `SMTP_PORT` | `mail.smtp2go.com` and `2525` by default; 587, 8025 and 80 work the same way (STARTTLS), and 465, 8465 and 443 use TLS from the start (465 sets it by itself; 8465 and 443 need `SMTP_SECURITY=tls`). |
| `SMTP_SECURITY` | `starttls` (default; TLS is required before signing in) or `tls` (465). `none` only for a server on the same machine. |
| `SMTP_USERNAME`, `SMTP_PASSWORD` | An SMTP user of SMTP2Go (`SMTP_PASSWORD_FILE` reads it from a file). |
| `MAIL_FROM`, `MAIL_FROM_NAME` | The sender: an address of a domain verified in SMTP2Go, and its name. |
| `ADMIN_EMAIL` | Where new account requests are announced (optional). |

Timeouts: 10 s to connect, 10 s for the greeting, 30 s per exchange; a temporary failure is retried twice, 5 s apart; at most 5 e-mails per address per day. These values are `MAIL` in `shared/config/src/server.ts`. The API signs in to the SMTP server when it starts and logs the result; to send a real test e-mail:

```bash
docker compose exec api node server.mjs mail:check someone@example.com
```

The container of the API needs a way out to the SMTP server (its outgoing network already allows it).

## Accounts and passwords

| Account | Where it lives | What it can do |
|---|---|---|
| Administrator | `.env` (`ADMIN_*`), written to the database again at every start | Approve account requests, create accounts, edit their profiles and notes, set their passwords, freeze and unfreeze them, delete them (with all their data); read the activity log (last 1000 entries) and the table of IP addresses; trim the database. It has no plan, and its password can only be changed in `.env`. |
| Users | Database | See and edit **their own** plan, attach files, change their password, profile and language. They cannot see other accounts. |

- **Registration** (`REGISTRATION_ENABLED`): from the sign-in page, people ask for an account with their given names, family names, date of birth, phone, e-mail, username and password. It works once the administrator approves it.
- **The administrator creates accounts with only a username and a password**; everything else can stay empty. A user whose profile is incomplete is reminded now and then (never forced) to complete it.
- **Usernames are the identity of an account and never change.** The ones people choose accept only `A-Z a-z 0-9 . _ -` (2 to 64 characters); the administrator may use any name that can be typed (1 to 64 characters, no invisible characters, no spaces at the ends or doubled), and so may the accounts of `.env`.
- **Passwords chosen by users** must have at least 8 characters, an uppercase letter, a lowercase letter, a symbol, and at least 2 digits that are not all next to each other; they cannot start or end with a symbol, and cannot contain `\`, `(`, `)`, `/` or `` ` ``. These rules do **not** apply to the administrator (whose password is in `.env`) nor to the passwords the administrator sets.
- Setting a password, freezing or deleting an account closes its open sessions. Deleting an account removes its plan, progress, files, tabs, tokens and sessions, and moves the backup of its plan to `data/trash/`.
- **Password reset by e-mail** is prepared for a future version (`PASSWORD_RESET_ENABLED=false`).

These rules are values in `shared/config/src/identity.ts`: change them there and rebuild.

## Plans

- Every new account starts with an empty plan (the minimum needed to exist).
- **In the app:** *Add* opens a wizard that creates lines and steps step by step; tapping a step opens its sheet. The editor checks the change while you type and explains exactly what is wrong (for example *“Circular dependency: A → B → A”* or *“Step X is scheduled on 10 March, after its own hard deadline (5 March)”*).
- **Tabs** group lines by topic; the main tab always shows everything. A line can be in several tabs (from the line's menu, or from the tab's *Lines* button), and a dependency on a step of another tab shows where it comes from and jumps there.
- **Tags** are short words on steps (`tags` in the file, *Details* in the editor); the list of steps filters by any of them, and its search looks at titles, descriptions, addresses, line names, keys and tags at once.
- **Priorities** (high, normal, secondary, optional) order the board and the lists.
- **Dates:** a step not checked 48 hours after its date fails with what depends on it; checking it later asks for a confirmation and reopens the line. After completing the last step of a line, the app offers to archive it (archived lines can be brought back or deleted).
- **With a file:** Settings → Plan → *Upload a plan (YAML)*. The file is cleaned (invisible characters, typographic quotes, Markdown fences), checked strictly and compared with the current plan; you see what will change before applying it. A file can replace the whole plan (`mode: full`) or only the lines it contains (`mode: lines`). The plan it replaces is kept and can be restored from the same place. *Download the plan (YAML)* gives the current plan with its tabs, priorities and progress.
- **Progress is part of the file:** every step checked by hand has `state: done` or `state: pending` (optionally with the date it was done), a decision has the chosen option. When a file is uploaded, the app checks that this progress makes sense and warns, step by step and with the fix, about steps done before what they require, steps of an option that was not chosen, steps done while blocked, dates in the future or before what they require, and milestones marked by hand.
- **With an AI assistant:** Settings → Plan → *Assistant prompts* downloads a Word document, in your language, that makes an assistant (ChatGPT, Claude, Gemini, Copilot…) write or change your `tasks.yaml`. You only write what you want. The document explains every rule with simple examples and ends with the usual mistakes, one by one, each with what is right and what is wrong (all of them checked against the app by the tests).
- **Replace or modify.** *Add* offers both routes, with an AI assistant or with a YAML file: modifying keeps the plan and changes what the file or the assistant brings; replacing a plan that has content asks twice and warns that its content and its files will be lost (a new account or an empty plan is replaced without asking).
- **Limits:** up to 1,048,576 steps per plan (`PLAN_STEPS_MAX`, counting every step created by `repeat`) and 64 MB of YAML (`MAX_UPLOAD_KB`, the sum of all its files). An assistant writes a plan of 6,144 steps or more as several files (`<name>.part1.yaml`, `<name>.part2.yaml`…, each one a complete YAML with its header); they are uploaded together (up to 256 files, `.yml` or `.yaml`) and joined back, with every problem of the parts explained (missing or repeated parts, a different plan, keys repeated across parts…). A single file needs no `.partN`.
- The format is described in [`data/README.md`](data/README.md). The six examples in `data/examples/` (in Spanish) show almost every feature.

The database is the source of truth. After every change, the API also writes `data/tasks.<username>.yaml` as a readable backup (it is never read back automatically).

## Files attached to steps and lines

| Kind | Accepted | What happens to it |
|---|---|---|
| Photos | Camera or photo library (JPEG, PNG, WebP, AVIF…), up to 100 MiB | The browser removes its metadata, scales it to fit in 2048 × 2048 pixels keeping its proportions (smaller photos keep their size) and converts it to WebP at quality 0.95; the server decodes and re-encodes it again (WebP quality 95), so nothing but the picture is kept, without lowering the quality silently. Stored up to 16 MiB. |
| PDF | `.pdf`, up to 32 MiB and 2000 pages | Opened by the server with pdf.js in a separate thread with limited time and memory: encrypted, broken or longer PDFs are rejected. The viewer draws its pages as images, so its scripts and forms never run; downloads are served as attachments with a sandbox policy. |
| Markdown, text | `.md`, `.txt`, up to 4 MiB | Must be text (UTF-8, no binary data). Markdown is displayed through a sanitizer (no HTML, no scripts). |

- Up to **32 files of each kind** per step and per line (line files: *Files* in the line's menu, or the *Files* tab of its editor). Every file gets a **square thumbnail** (the photo or the first page, enlarged and cropped to fill it; the step shows the first one), a read-only viewer (photos with zoom, PDFs page by page, Markdown rendered, text as it is), a download button and a delete button (with confirmation, also from the viewer).
- Each account has **10 GiB** (`STORAGE_QUOTA_MB`); from **9 GiB** (`STORAGE_WARN_MB`) the app warns every time it opens.
- **Storage:** files go to an S3-compatible storage under `users/<account uid>/<file uid>` (and `….thumb.webp`), never to the database. By default it is the bundled `s3` service, which writes them as plain files to the `s3/` folder next to `.env` (a bind mount, not a volume: back it up as any folder). To use AWS S3, Cloudflare R2, Backblaze B2, MinIO, Garage…, remove `s3` from `COMPOSE_PROFILES` and set the `S3_*` variables (see `.env`). The API waits for the storage when it starts; if the storage stops later, plans keep working and only files report that they are unavailable.
- Installed apps keep a limited copy for viewing and clean it when it is no longer needed.

## Languages

Spanish (Spain, Mexico, Argentina, Chile), English (Canada, United Kingdom, India), French (France, Canada), Portuguese (Brazil, Portugal), Italian and Hindi. The language is never part of the address. Before signing in, it is chosen from the device languages, then the country of the IP address, then the time zone, and finally English. Once signed in, the language saved in the account wins on every device. Times follow each person's choice of 12 or 24 hours (*automatic*: the device's own format), in any language.

## Large plans

The diagram draws only what is around the view, and its drawing is split in layers: the tracks, the effects that move, and the stations with their labels. While the view is moved or zoomed, the browser's compositor moves the layers already drawn (the drawing is not redone on every frame); it is drawn again, sharp, once the view rests. The small triangles that run along the routes in progress and the pulses of the steps that can be done are drawn on one canvas (Canvas 2D), at 30 frames per second, and only while something moving is on screen; without Canvas 2D (or with forced colours) the SVG draws them as before. Far away, stations are drawn without their texts. These values are `DIAGRAM_PERF`, `FLOW_FX` and `HALO_FX` in `shared/config/src/client.ts`.

## Settings (`.env`)

One `.env` is shared by every service; each container only receives what it needs.

| Variable | Meaning |
|---|---|
| `ADMIN_USERNAME`, `ADMIN_PASSWORD` | The account that manages users (required). |
| `INITIAL_USER_USERNAME`, `INITIAL_USER_PASSWORD`, `INITIAL_USER_FIRST_NAMES`, `INITIAL_USER_LAST_NAMES`, `INITIAL_USER_BIRTH_DATE`, `INITIAL_USER_PHONE`, `INITIAL_USER_EMAIL` | First user, created once if it does not exist (optional). |
| `REGISTRATION_ENABLED` | Account requests from the sign-in page (approved by the administrator). |
| `PASSWORD_RESET_ENABLED` | Password reset by e-mail (prepared; keep `false`). |
| `JWT_SECRET` | Secret that signs sessions (32+ characters). Empty: generated and kept in the database. |
| `SESSION_DAYS` | Days a session lasts (1–365). |
| `ALLOWED_HOSTS` | Domains and IPs the site answers to (see above). |
| `SHARE_BASE_URL`, `SHARE_SUBDOMAIN` | Address of the shared links (see [Shared links](#shared-links)). |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURITY`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `MAIL_FROM`, `MAIL_FROM_NAME`, `ADMIN_EMAIL` | E-mails about accounts (see [E-mails](#e-mails-smtp2go)). Empty `SMTP_USERNAME`: none. |
| `PUBLIC_URL` | Public address (links, `robots.txt`, `sitemap.xml`, `ai.txt`, `llms.txt`). |
| `SITE_NAME`, `SITE_DESCRIPTION` | Name and description for search engines and link previews. Empty: taken from each language. |
| `ALLOW_AI_CRAWLERS`, `ALLOW_INDEXING` | Let AI assistants and search engines read the public pages. |
| `CORS_ORIGINS` | Other web sites allowed to call the API from a browser: `*` (any; sessions still need the cookie of this site or a token) or a comma-separated list of exact origins (`https://a.example.com,capacitor://localhost`). This site itself never needs to be listed. |
| `HOST_PORT` | Port of the computer where the gateway publishes the site. |
| `TZ` | Time zone of the server. |
| `API_REPLICAS`, `WEB_REPLICAS` | Instances behind the gateway (1 by default, 1 or more). |
| `GATEWAY_SECRET` | Key the gateway sends to the API (32+ letters, digits, `-` or `_`). Empty: generated by `migrate`. |
| `TRUSTED_PROXIES` | Proxies in front of the gateway whose `X-Forwarded-For` is believed (addresses or ranges). |
| `GATEWAY_BODY_MAX` | Largest request the gateway accepts. |
| `IMAGE_TAG` | Tag of the images built by Compose. |
| `ACK_MINOR_MS`, `ACK_MAJOR_MS` | Time the server has to confirm small and large changes before they are cancelled. |
| `SYNC_INTERVAL_S` | How often every open session asks for changes made elsewhere (5–60 s). |
| `OPS_EARLY_REPLY_MS`, `OPS_FLEX_MS`, `OPS_POLL_MS`, `OPS_POLL_WINDOW_MS` | Changes that can be asked about: «in progress» answer after 8 s, 10 s of flexibility before a change fails, the browser asks every 1 s for 10 s (see [Timeouts and changes that can be asked about](#timeouts-and-changes-that-can-be-asked-about)). |
| `STORAGE_QUOTA_MB`, `STORAGE_WARN_MB` | Space for files per account, and the warning point. |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_PREFIX`, `S3_FORCE_PATH_STYLE`, `S3_TIMEOUT_S` | File storage: the bundled `s3` service (default) or any S3-compatible service. |
| `DB_CLIENT` | `postgres` (default), `mysql` or `mariadb`. |
| `COMPOSE_PROFILES` | Bundled services to start: the database (`postgres`, `mysql` or `mariadb`; none for an external one) and `s3` (none for an external storage). Default: `postgres,s3`. |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | Database connection. `DATABASE_URL` replaces them all. |
| `DB_SSL`, `DB_SSL_CA_FILE` | Encryption: `false`, `true`, `require` or `aws-rds`; optional own CA. |
| `DB_POOL_MAX` | Connections per API instance. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Push notifications. Empty keys: generated and kept in the database. |
| `MAX_UPLOAD_KB`, `PLAN_STEPS_MAX` | Largest plan file (64 MB) and most steps of a plan (1,048,576). |
| `GATEWAY_PROXY_TIMEOUT` | Pause the gateway waits between two reads or writes of a request (10 s). |
| `LOG_LEVEL`, `TRUST_PROXY`, `PUID`, `PGID` | Advanced. |

Everything that does not depend on the installation (sizes, limits, rules, colours, timings, cache sizes, carousel photos, calendar options…) lives in `shared/config/src/`: change it there and rebuild with `docker compose up -d --build`. The five text sizes and the five interface sizes of each kind of screen, and the default ones, are `TEXT_SIZES` and `UI_SIZES` in `shared/config/src/client.ts`; each person picks theirs in Settings (with a preview), separately for phones and for computers, and it is saved in the account.

## Database

PostgreSQL is bundled and configured by default. MySQL 8.4 and MariaDB 11.4 are bundled too (Compose profiles `mysql` and `mariadb`), and an external server works as well (for example AWS RDS or Aurora: leave `COMPOSE_PROFILES` empty and set `DB_HOST`, `DB_USER`, `DB_PASSWORD` and `DB_SSL=aws-rds`). The schema is created and migrated automatically by `migrate`.

Command line tools (inside an API container):

```bash
docker compose exec api node server.mjs db:export > backup.json        # every table, engine-independent JSON
docker compose exec -T api node server.mjs db:import - < backup.json   # replaces the database contents
docker compose exec api node server.mjs check /app/data/examples/mudanza/tasks.yaml
docker compose exec api node server.mjs uid 5                         # new 64-character identifiers
docker compose exec api node server.mjs docs                          # rewrites the prompt.docx of data/examples
docker compose exec api node server.mjs db:rollback                   # undoes the last migration
docker compose exec api node server.mjs mail:check ana@example.com    # signs in to SMTP2Go and sends a real test e-mail
```

`db:export` / `db:import` also move the data from one engine to another. The administration's *Database* tab trims only what is certainly unused (files and progress of steps that exist neither in a plan nor in its backup, files nobody refers to, old changes, expired tokens, old reminders, failing push subscriptions, addresses not seen for months), always with a preview first.

**Backups:** run `db:export` regularly (accounts, plans, progress and the list of files) and copy the `s3/` folder at the same time (the files themselves; with an external storage, its own backups or versioning), and keep `data/` and your `.env` copy.

## Security

- Every input is cleaned in the browser before it is sent and checked again in the API when it arrives (texts, keys, dates, YAML, files).
- Passwords are stored with bcrypt; sessions travel in an `HttpOnly`, `SameSite=Lax` cookie (`Secure` behind HTTPS); sign-in, registration and password changes are rate limited at the gateway and in the API.
- The API and the database are not reachable from outside: only through the gateway, which signs every request with its key.
- The site sends a strict Content Security Policy, everything is served from the server itself (no CDNs), and only the addresses in `ALLOWED_HOSTS` are answered.
- About the browser console: warnings such as *“Unrecognized feature: 'browsing-topics'”* or *“'interest-cohort'”* in `Permissions-Policy` come from a proxy or host in front of the site (this site only sends `camera=(self), microphone=(), geolocation=(), payment=(), usb=()`), and *“Banner not shown: beforeinstallpromptevent.preventDefault() called”* is expected: the app shows its own *Install* button instead of the browser banner.
- `.env` never enters an image (see `.dockerignore`); the site and the gateway receive none of its passwords.
- The production images contain no source code and no development tools. Packages with critical vulnerabilities are not allowed in them (checked with `npm audit --omit=dev`), and deprecated packages are only allowed while building.

## Development

```bash
npm ci                  # every workspace (Node 22 or newer)
npm run typecheck       # TypeScript in every workspace
npm test                # core, i18n, api and web tests
npm run coverage        # the same tests measuring coverage (coverage/ of each workspace)
npm run schema          # regenerates data/schema/tasks.schema.json
npm run docs            # regenerates data/examples/*/prompt.docx
npm run dev:api         # API with reload (needs a database: see the DB_* variables)
npm run dev:web         # site with Vite (DEV_API_URL and DEV_GATEWAY_KEY point it to the API)
```

- `shared/config` holds every tunable value; `shared/i18n` one messages file per locale (every file has the same keys, checked by the tests); `shared/core` the format, the engine, the layout and the sanitizers, used by the browser and the API.
- `api/` builds into one bundle (`dist/server.mjs`) plus three runtime packages (`sharp`, `@napi-rs/canvas`, `pdfjs-dist`); `web/` builds a static site served by a dependency-free Node server (`web/serve/server.mjs`).
- Each service has its own `Dockerfile` (`api/`, `web/`, `gateway/`, `storage/`); the build context is always the root of the project.
- To add a language: add it to `shared/config/src/locales.ts`, copy a messages file in `shared/i18n/messages/`, translate it, and (for the document for assistants) add a text in `api/src/docs/text/`.
