# Environment and addresses of Action Plan

REQ_ENV_GUIDE, REQ_ENV_EXAMPLE, REQ_URL_SERVICES, REQ_API_CHAIN, REQ_API_PATH, REQ_NETWORK_PANEL and the
owner's item «Complete and document the environment template».

- **`example.env`** (root of the delivery) documents every variable read by the app and its deployment
  services, one block per variable: what it does, who reads it and when (`Read by:`), its default or
  `REQUIRED`, at least two examples (`## Examples:`, or every value under `## Values:` when there are
  only a few), and the line of the setting. Its credentials are placeholders that start with
  `change-this`; the secrets generated at the first start are empty. Variants and the internal
  variables (never set in `.env`) close the file.
- **Conventions** (the same in `example.env` and in `.env`): `NAME=value` a setting; `# NAME=value`
  an optional setting that is off, showing its default; `## …` documentation (the indented
  `##     NAME=value` lines are examples, never read); `### …` titles.
- **`.env`** is the file of the installation, made from `example.env` (`cp example.env .env`) and
  never part of the delivery: the same structure with the values of the installation. Keep it
  `chmod 600`, keep your own copy somewhere safe. `.gitignore` keeps it out of the repository.
- `src/backend/test/env-inventory.test.ts` scans the code, `compose.yml`, `stack.yml`, the gateway's
  template, the entrypoints and the Dockerfiles, and fails when a variable that is read is missing
  from `example.env`, when `example.env` documents a variable nobody reads, when an example
  credential of `example.env` could be a real one, or when `.env` (when there is one next to it)
  sets one that `example.env` does not document.
- The [reference of the settings](#reference-of-the-settings) at the end of this guide is generated
  from `example.env` (`npm run docs:env`); `npm run check` fails when it is out of date.

## Who reads what, and when

| Component | Reads | When |
|---|---|---|
| Docker Compose | `${…}` of `compose.yml` from the shell and then `.env` (or `--env-file`); `COMPOSE_PROFILES` | every `docker compose` command |
| `backend`, `migrate` | the whole `.env` (`env_file`), plus `GATEWAY_KEY_FILE` and `GATEWAY_REQUIRED` set by compose.yml | at start (run time) |
| `app` (site server) | `ALLOWED_HOSTS`, `PUBLIC_APP_URL`, `PUBLIC_API_URL`, `API_BASE_PATH`, `SITE_NAME`, `SITE_DESCRIPTION`, `SITE_NAME_ES/EN/PT/FR`, `SITE_DESCRIPTION_ES/EN/PT/FR`, `ALLOW_AI_CRAWLERS`, `ALLOW_INDEXING`, `TZ`, and `API_INTERNAL_URL` (internal: the gateway) — none of the passwords | at start (run time); the lists of the administration every minute through the API |
| `app` image | `BUILD_ID` (build argument) | build time |
| `gateway` | `GATEWAY_*`, `API_BASE_PATH`, `TRUSTED_PROXIES`, `TZ` (compose.yml passes them with defaults), `BACKEND_UPSTREAM`, `APP_UPSTREAM` (internal) | at start: `12-gateway-key.envsh` checks them, then the template is rendered |
| `s3` | `S3_ACCESS_KEY` → `ROOT_ACCESS_KEY`, `S3_SECRET_KEY` → `ROOT_SECRET_KEY`, `S3_REGION`, `PUID`, `PGID`, `TZ` | at start |
| `db` | `DB_NAME`, `DB_USER`, `DB_PASSWORD` → `POSTGRES_*` | first start of an empty volume only |
| Docker Swarm (`stack.yml`) | the `${…}` values rendered with `docker compose --env-file .env -f stack.yml config`; secrets from `docker secret` | at deploy time |

**Precedence.** For the `${…}` of `compose.yml`: a variable exported in the shell that runs
`docker compose` wins over `.env`, and `.env` wins over the default written after `:-` in
`compose.yml`. Inside `backend`/`migrate`, the `environment:` of compose.yml wins over `env_file`.
In the API, an empty value means «not set» (the default applies) unless the comment of
`example.env` says otherwise (`IP_COUNTRY_FILE`); out-of-range numbers are kept inside their
bounds; a value that cannot work stops the start with a message that names the setting.
`NAME_FILE` (Docker secrets) replaces `NAME`; setting both stops the start.

**What the administration can change (REQ_NETWORK_PANEL).** Administration → Network edits three lists
without touching `.env`: the allowed hosts (`ALLOWED_HOSTS`), the addresses of the API
(`PUBLIC_API_URL`) and the CORS origins (`CORS_ORIGINS`). A list saved there replaces the one of
`.env` until it is restored; every API replica reads it again within 15 s, and the site server
learns it from the API. `API_BASE_PATH`, the trusted proxies of the gateway and the cookie stay in
`.env` only: the API belongs to its database.

The complete list with defaults is `example.env`; the timeouts are explained in
[timeouts.md](timeouts.md).

## Public addresses and internal hosts (REQ_URL_SERVICES)

| Kind | Settings | Seen by |
|---|---|---|
| Public address of the site | `PUBLIC_APP_URL` (`https://plan.example.com`, a path allowed) | browsers, e-mails, shared links `{PUBLIC_APP_URL}/shr/{token}`, robots/sitemap |
| Addresses of the API, in order | `PUBLIC_API_URL` (empty = `self`, the site's own origin; else a list such as `self,https://api.example.com,http://10.0.0.5:8080`, origins without a path, at most 16) | browsers (written into the page by the site server), external clients |
| Path of the API | `API_BASE_PATH` (`/api/` by default, or a path below it such as `/api/beta/v1/`; only in `.env`) | every address of the API; the gateway rewrites it to the API's own `/api/` |
| Hosts allowed | `ALLOWED_HOSTS` (must include every host above; checked at start) | API and site (421 otherwise) |
| Internal service hosts | `DB_HOST=db`, `S3_ENDPOINT=http://s3:7070`, `backend:3001`, `app:3000` (Swarm: `tasks.backend:3001`), `http://gateway:8080` (the site server asking the API) | only the Docker networks |

The site server writes three tags into every page: `<meta name="ap-api-addresses">` (the list in
force), `<meta name="ap-api-path">` (`API_BASE_PATH`) and `<meta name="ap-api-instance">` (the
identity of this installation, derived from the session secret and a random identifier of the
database). It adds every origin of the list to `connect-src` and `img-src` of its
Content-Security-Policy. The same images work for every topology: the addresses are read at run time.

### The fallback chain (REQ_API_CHAIN)

With one address on the page's own origin nothing changes: requests go to `API_BASE_PATH` with the
session cookie. With several addresses, or one on another origin:

1. the app asks every address «who are you?» (`GET {address}{API_BASE_PATH}instance`) at once and
   uses the first one **in order** that answers as this same installation: its identity must be
   the one written in the page, and when someone is signed in it must also sign a fresh challenge
   with the key of that session (a proof no other installation can make — a staging copy, an old
   server or a mistyped DNS record is never used);
2. each address gets 3.9 s (`TIMEOUTS_MS.clientApiProbe`); an `http://` address is skipped on pages
   opened over `https://` (browsers block mixed content, and the API warns about it at start);
3. on an origin other than the page's, the session travels as `Authorization: Bearer` (a JWT handed
   to the app at sign-in, kept on the device, forgotten at sign-out), never as a third-party
   cookie; pictures and files carry a short signed key (`?media=`) instead;
4. when the address in use stops answering, the chain is walked again.

### Same origin (base case: one proxy in front)

```
PUBLIC_APP_URL=https://plan.example.com
PUBLIC_API_URL=
API_BASE_PATH=/api/
SESSION_COOKIE_SAMESITE=lax
ALLOWED_HOSTS=plan.example.com
```

Everything (`/`, `/api/`, `/shr/`) goes to the gateway (`HOST_PORT`). CORS is not involved.

### API on another origin (same site or another one)

```
PUBLIC_APP_URL=https://plan.example.com
PUBLIC_API_URL=https://api.example.net
SESSION_COOKIE_SAMESITE=lax
ALLOWED_HOSTS=plan.example.com,api.example.net
```

Both names reach the gateway (or two gateways of the same installation). The app keeps a Bearer
session for that origin, so `lax` works even across registrable domains; `none` is needed only by
another web site of yours that calls the API with the cookie from another site (HTTPS required,
checked at start).

### Several addresses (fallback)

```
PUBLIC_APP_URL=https://plan.example.com
PUBLIC_API_URL=self,https://api.example.com,https://api.example.net,http://10.0.0.5:8080
ALLOWED_HOSTS=plan.example.com,api.example.com,api.example.net,10.0.0.5
```

Each address must reach the same installation (the same database): the app checks it before using
it. The last one serves pages opened over plain http inside the network.

### The API under another path (REQ_API_PATH)

```
API_BASE_PATH=/api/beta/v1/
```

The gateway answers the API only at that path on every address (`/api/` alone answers
`404 not-found`), and gives the request to the API as its own `/api/…`. The app, the shared links
and the service worker use it. It lives only in `.env` because the API belongs to its database.

### What browsers require, and what the API does

- **CORS with credentials needs exact origins.** `CORS_ORIGINS=*` (the default, the owner's rule)
  lets any origin call the API, but `Access-Control-Allow-Credentials: true` is sent only to the
  origin of `PUBLIC_APP_URL` and to the origins listed in `CORS_ORIGINS` (when it is a list). A web
  page of another origin therefore never reads an answer made with someone's cookie; it can still
  use an access token (`Authorization: Bearer`, Settings → Apps).
- **Cookies.** The session cookie is `HttpOnly`, `SameSite` from `SESSION_COOKIE_SAMESITE`
  (`Lax` by default) and `Secure` behind HTTPS (always with `none`). It lasts `SESSION_DAYS`.
- **CSRF.** A change (`POST`, `PUT`, `PATCH`, `DELETE`) authenticated by the cookie whose `Origin`
  is neither the API's own host nor a credentialed origin is refused with
  `403 origin-not-allowed`, before anything is written. Requests with a Bearer token, and requests
  without `Origin` (curl, scripts), are not concerned.
- **TLS.** Terminate it in front of the gateway (Nginx Proxy Manager, a load balancer, Cloudflare)
  with the certificates of every name, send `X-Forwarded-Proto: https`, and list that proxy in
  `TRUSTED_PROXIES`. The gateway and the services speak plain HTTP inside the Docker networks.

### An external client

```bash
# A token is created by the person in Settings → Apps (or POST /api/auth/token)
curl -H "Authorization: Bearer $TOKEN" https://api.example.com/api/plan
# A change carries an identifier: a retry with the same one is never applied twice
curl -X POST -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
     -H "X-Op-Id: $(uuidgen | tr -d -)" -d '{"rev": 12, "ops": []}' https://api.example.com/api/plan/edit
```

With `API_BASE_PATH=/api/beta/v1/` the same calls go to `https://api.example.com/api/beta/v1/plan`.
The API contract (revisions, operations, errors, limits) is `src/backend/openapi/openapi.yaml`
(REQ_API_GUIDE, [docs/api](api/README.md)).

## Site name and language (REQ_LANDING_LANGUAGE)

The home page and the metadata of the site follow the visitor's language (Spanish, English,
Portuguese, French), and the visitor can change it. For each language the site uses
`SITE_NAME_<LANGUAGE>` / `SITE_DESCRIPTION_<LANGUAGE>` when set, otherwise `SITE_NAME` /
`SITE_DESCRIPTION`, otherwise the app's own texts in that language.

## Activity log (REQ_LOG_ROLLING)

One rolling table: every account keeps its latest `ACTIVITY_LOG_USER_MAX` actions (700 by default,
shown to the person in Settings); the administration keeps its latest `ACTIVITY_LOG_ADMIN_MAX`
(1000); the administrator sees those together with the latest `ACTIVITY_LOG_ADMIN_PER_USER` (200) of
every account. Older entries are deleted every 5 minutes.

## PostgreSQL: main and backup

- Main: `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `DB_SSL`, `DB_SSL_CA_FILE`,
  `DB_POOL_MAX`, or `DATABASE_URL` (wins over the separate fields). Bundled: profile `postgres`,
  host `db` on the internal network `data`. External: remove `postgres` from `COMPOSE_PROFILES`,
  point `DB_HOST` to it and choose `DB_SSL` (`require` with your CA, `aws-rds` for Amazon RDS).
- Backup: a second, separate PostgreSQL with its own connection (`BACKUP_DB_*` or
  `BACKUP_DATABASE_URL`), bundled as `db-backup` (profile `backup-db`) or external. The backup
  starts **disabled**; the administrator turns it on in Administration → Backup (typing
  `BACKUP_DB_NAME` to confirm), which makes one full copy; after that only committed transactions
  are copied, in commit order. The copy is rebuilt only by turning the backup off and on again.
- PostgreSQL is the only engine: `DB_CLIENT=mysql|mariadb|sqlite` or a `mysql://` URL stops the
  start with the setting to change.

## S3: bundled or external

- Bundled (profile `s3`): versitygw writes every object as a file of `./s3` (a folder of the host,
  not a volume). `S3_ENDPOINT=http://s3:7070`, any two keys.
- External (AWS S3, Cloudflare R2, Backblaze B2, MinIO, Garage): remove `s3` from
  `COMPOSE_PROFILES`; `S3_ENDPOINT=https://…` (TLS), `S3_REGION`, the bucket and keys, and
  `S3_FORCE_PATH_STYLE=false` for AWS.

## Mail

E-mail is configured only in the administration panel (Administration → E-mail): server, port,
security, user, password and sender, saved and tested there; nothing is sent to people until a test
code sent from that configuration is confirmed. The SMTP password is stored encrypted with
`SECRETS_KEY` (or the key «migrate» writes to `SECRETS_KEY_FILE`). There are no `SMTP_*` variables.

With a verified mail server, important and critical errors are also e-mailed to the administrator
(every error is written to the log in any case), at most `ERROR_MAIL_DAILY_MAX` a day (10 by
default; `0` turns them off). The administration can change that number (Administration → E-mail)
and restore the value of `.env`; the last e-mail allowed in a day says it is the last one.

## Checking a configuration

```bash
docker compose config                      # the values Compose will use (interpolated)
docker compose run --rm migrate            # loads the settings: a wrong value stops with its name
docker compose exec gateway nginx -T       # the effective nginx configuration
```

## Reference of the settings

Every setting of `example.env`, by section: its default (or `REQUIRED`), who reads it, and the first
sentence of its documentation. `example.env` has the full text and the examples.

<!-- env-reference:start -->
<!-- Generated from example.env by «npm run docs:env» (src/scripts/env-reference.mjs): do not edit by hand. -->

### Accounts

| Variable | Default | Read by | What it does |
|---|---|---|---|
| `ADMIN_USERNAME` | REQUIRED | backend and migrate (env_file), at start. | The administrator: manages accounts, the activity log, the network, e-mail and the database; it has no plan. |
| `ADMIN_PASSWORD` | REQUIRED | backend and migrate (env_file), at start. | Password of the administrator, up to 1000 characters. |
| `INITIAL_USER_USERNAME` | empty (no first user). | backend and migrate (env_file), at start. | Username of the first user. |
| `INITIAL_USER_PASSWORD` | empty. | backend and migrate (env_file), at start. | Password of the first user, required when INITIAL_USER_USERNAME is set. |
| `INITIAL_USER_FIRST_NAMES` | empty. | backend and migrate (env_file), at start. | Given names of the first user (profile only; the person can complete it later). |
| `INITIAL_USER_LAST_NAMES` | empty. | backend and migrate (env_file), at start. | Family names of the first user (profile only), same rules as the given names. |
| `INITIAL_USER_BIRTH_DATE` | empty. | backend and migrate (env_file), at start. | Birth date of the first user (profile only). |
| `INITIAL_USER_PHONE` | empty. | backend and migrate (env_file), at start. | Phone of the first user (profile only): an optional «+», then digits, spaces, hyphens, dots and parentheses; 6 to 15 digits. |
| `INITIAL_USER_EMAIL` | empty. | backend and migrate (env_file), at start. | E-mail of the first user (profile only, nothing is sent to it): a valid address of at most 254 characters. |
| `REGISTRATION_ENABLED` | true. | backend and migrate (env_file), at start. | People can ask for a free account from the sign-in page; an account asked for works once the administrator approves it. |
| `JWT_SECRET` | empty (generated once). | backend and migrate (env_file), at start. | Secret that signs the sessions and the access tokens of apps (JWT), 32 characters or more. |
| `SESSION_DAYS` | 30. | backend and migrate (env_file), at start. | Days a session lasts before signing in again, 1 to 365. |
| `SESSION_COOKIE_SAMESITE` | lax. | backend and migrate (env_file), at start. | SameSite of the session cookie of the site. lax: right for every topology of the app (when the app uses an address of the API on another origin it keeps its session as «Authorization. |

### Site and public addresses

| Variable | Default | Read by | What it does |
|---|---|---|---|
| `ALLOWED_HOSTS` | 0.0.0.0 (every address). | app and backend (compose.yml and stack.yml pass it), at start. | Domains and IP addresses the site and the API answer to, separated by commas; any other address gets an error page (421). 0.0.0.0 or * allows every address. |
| `PUBLIC_APP_URL` | empty (the address the site is opened on). | app and backend (compose.yml passes it), at start. | Public address of the site, with https:// (a path is allowed: https://example.com/plan). |
| `PUBLIC_API_URL` | empty (self). | app and backend (compose.yml passes it), at start. | Addresses of the API, in the order the app tries them, separated by commas (fallback chain, at most 16). |
| `API_BASE_PATH` | /api/. | gateway, app and backend, at start. | Path of the API on every address: /api/ or a path below it, made of letters, digits, «.», «_», «-» and «~» between its «/», at most 120 characters. |
| `CORS_ORIGINS` | *. | backend and migrate (env_file), at start. | Which OTHER web sites may call the API from a browser. * = any site may call it, but without the session cookie (browsers only send cookies with CORS to exact origins, so credentials are allowed only for PUBLIC_APP_UR… |
| `SITE_NAME` | empty (the app's own name in each language). | app (the site server; compose.yml passes it), at start. | Name of the site in every language without its own name (Spanish uses this one too). |
| `SITE_DESCRIPTION` | empty (the app's own description). | app (the site server; compose.yml passes it), at start. | Description of the site in every language without its own description. |
| `SITE_NAME_ES` | empty. | app (the site server; compose.yml passes it), at start. | Name of the site in Spanish (otherwise SITE_NAME). |
| `SITE_NAME_EN` | empty. | app (the site server; compose.yml passes it), at start. | Name of the site in English (otherwise SITE_NAME). |
| `SITE_NAME_PT` | empty. | app (the site server; compose.yml passes it), at start. | Name of the site in Portuguese (otherwise SITE_NAME). |
| `SITE_NAME_FR` | empty. | app (the site server; compose.yml passes it), at start. | Name of the site in French (otherwise SITE_NAME). |
| `SITE_DESCRIPTION_ES` | empty. | app (the site server; compose.yml passes it), at start. | Description of the site in Spanish (otherwise SITE_DESCRIPTION). |
| `SITE_DESCRIPTION_EN` | empty. | app (the site server; compose.yml passes it), at start. | Description of the site in English (otherwise SITE_DESCRIPTION). |
| `SITE_DESCRIPTION_PT` | empty. | app (the site server; compose.yml passes it), at start. | Description of the site in Portuguese (otherwise SITE_DESCRIPTION). |
| `SITE_DESCRIPTION_FR` | empty. | app (the site server; compose.yml passes it), at start. | Description of the site in French (otherwise SITE_DESCRIPTION). |
| `ALLOW_AI_CRAWLERS` | true. | app (the site server; compose.yml passes it), at start. | Let AI assistants and their crawlers read the public pages (robots.txt and llms.txt). |
| `ALLOW_INDEXING` | true. | app (the site server; compose.yml passes it), at start. | Let search engines index the public pages (robots.txt, sitemap.xml and the meta tags). |
| `HOST_PORT` | 8080. | Docker Compose (compose.yml, stack.yml), at every docker compose command. | Port of this computer where the gateway publishes the site and the API (plain HTTP. |
| `TZ` | UTC. | every service (compose.yml passes it), at start. | Time zone of the servers, from the tz database: whole-day dates, reminders and the times of the logs. |

### Gateway and replicas

| Variable | Default | Read by | What it does |
|---|---|---|---|
| `APP_REPLICAS` | 1 in compose.yml, 2 in stack.yml. | Docker Compose (compose.yml, stack.yml), at every docker compose command. | Instances of the site server (app). |
| `BACKEND_REPLICAS` | 1 in compose.yml, 2 in stack.yml. | Docker Compose (compose.yml, stack.yml), at every docker compose command. | Instances of the API (backend). |
| `GATEWAY_REPLICAS` | 2. | Docker Compose rendering stack.yml. | Gateways of stack.yml (Swarm), spread over the nodes. |
| `GATEWAY_SECRET` | empty (generated once). | backend, migrate and gateway, at start. | Key the gateway sends with every request to the API (requests without it are refused). |
| `TRUSTED_PROXIES` | empty (no proxy is believed). | gateway (compose.yml and stack.yml pass it with its default), at start. | Proxies in front of the gateway (your nginx, a load balancer, a CDN) whose X-Forwarded-For is believed, as addresses or ranges separated by commas. |
| `GATEWAY_BODY_MAX` | 134217728 (128 MiB). | gateway and backend, at start. | Largest request body the gateway accepts (REQ_LIMIT_NGINX), in bytes; k, m and g are binary as nginx reads them (128m = 134217728). |
| `GATEWAY_PROXY_TIMEOUT` | 13s. | gateway and backend, at start. | Longest pause the gateway waits while reading the answer of an instance or sending it the request (proxy_read_timeout / proxy_send_timeout), in nginx time (13s, 19500ms, 1m). |
| `GATEWAY_DOCX_TIMEOUT` | 67s. | gateway (compose.yml and stack.yml pass it with its default), at start. | The same pause for the documents for an assistant (DOCX) and the download of a whole plan as YAML (the person's own and the one the administrator downloads for an account): the API generates them for at most 65 s. |
| `GATEWAY_MAIL_TIMEOUT` | 27s. | gateway (compose.yml and stack.yml pass it with its default), at start. | The same pause for the e-mail routes of the administration (/api/admin/mail and everything below it): a test e-mail or a message waits up to 25 s for the mail server. |
| `GATEWAY_CONNECT_TIMEOUT` | 6500ms. | gateway (compose.yml and stack.yml pass it with its default), at start. | Longest wait to connect to an instance of the site or the API (proxy_connect_timeout). |
| `GATEWAY_CLIENT_BODY_TIMEOUT` | 39s. | gateway (compose.yml and stack.yml pass it with its default), at start. | Longest pause between two reads of the body sent by a client (an upload). |
| `GATEWAY_CLIENT_HEADER_TIMEOUT` | 19500ms. | gateway (compose.yml and stack.yml pass it with its default), at start. | Longest wait for the headers of a request. |
| `GATEWAY_SEND_TIMEOUT` | 78s. | gateway (compose.yml and stack.yml pass it with its default), at start. | Longest pause between two writes to a client (a download). |
| `GATEWAY_API_RATE` | 30r/s. | gateway (compose.yml and stack.yml pass it with its default), at start. | Requests per second (or minute) to the API from one address. |
| `GATEWAY_API_BURST` | 120. | gateway (compose.yml and stack.yml pass it with its default), at start. | Requests to the API one address may send above the rate before the gateway answers 429. |
| `GATEWAY_LOGIN_RATE` | 20r/m. | gateway (compose.yml and stack.yml pass it with its default), at start. | Sign-in attempts per minute (or second) from one address. |
| `GATEWAY_LOGIN_BURST` | 10. | gateway (compose.yml and stack.yml pass it with its default), at start. | Sign-in attempts above the rate before the gateway answers 429. |
| `GATEWAY_SITE_RATE` | 60r/s. | gateway (compose.yml and stack.yml pass it with its default), at start. | Requests per second to the site (pages, scripts, images) from one address. |
| `GATEWAY_SITE_BURST` | 300. | gateway (compose.yml and stack.yml pass it with its default), at start. | Requests to the site above the rate before the gateway answers 429. |
| `GATEWAY_CONN_PER_IP` | 80. | gateway (compose.yml and stack.yml pass it with its default), at start. | Connections one address may keep open at the same time. |
| `IMAGE_TAG` | the version of the app (the «version» of src/package.json). | Docker Compose (compose.yml, stack.yml), at every docker compose command. | Tag of the images (action-plan-<service>:<tag>) built by «docker compose build» and run by compose.yml and stack.yml. |
| `BUILD_CA_FILE` | empty (no extra authority). | the build of the four images (docker compose build). | The certificate authority (a PEM file) of a proxy that inspects TLS, for the downloads of «docker compose build» (npm packages and the packages of the base images); it is passed as a build secret and never stays in an… |
| `REGISTRY` | empty (local images). | Docker Compose rendering stack.yml. | Registry prefix of the images for stack.yml (Swarm pulls them on every node), with a final slash. |
| `BUILD_ID` | empty (the date and time of the build). | the build of the app image (docker compose build). | Identifier of the build of the site, shown in «About» and used by the service worker to detect updates. |

### Base images of the containers

| Variable | Default | Read by | What it does |
|---|---|---|---|
| `APP_NODE_BUILD_IMAGE` | empty (node:26.13.1-alpine3.24). | the build of the app image (docker compose build). | If empty will use node:26.13.1-alpine3.24 (recommended) as a base for building the docker image of the site (install, lint, tests, build). |
| `APP_NODE_RUNTIME_IMAGE` | empty (the image of APP_NODE_BUILD_IMAGE). | the build of the app image (docker compose build). | If empty will use the build image (APP_NODE_BUILD_IMAGE) as the base of the final image of the site, the one that runs. |
| `BACKEND_NODE_BUILD_IMAGE` | empty (node:26.13.1-alpine3.24). | the build of the backend image (docker compose build). | If empty will use node:26.13.1-alpine3.24 (recommended) as a base for building the docker image of the API (install, lint, tests, build). |
| `BACKEND_NODE_RUNTIME_IMAGE` | empty (the image of BACKEND_NODE_BUILD_IMAGE). | the build of the backend image (docker compose build). | If empty will use the build image (BACKEND_NODE_BUILD_IMAGE) as the base of the final image of the API (backend, migrate and backup services). |
| `GATEWAY_NGINX_IMAGE` | empty (nginx:1.30.6-alpine3.24). | the build of the gateway image (docker compose build). | If empty will use nginx:1.30.6-alpine3.24 (recommended) as the base of the gateway image. |
| `S3_VERSITYGW_IMAGE` | empty (versity/versitygw:v1.10.0). | the build of the s3 image (docker compose build). | If empty will use versity/versitygw:v1.10.0 (recommended, Alpine based) as the base of the bundled file storage (profile «s3»). |
| `POSTGRES_COMPOSE_IMAGE` | empty (postgres:18.7-alpine3.24). | Docker Compose (compose.yml, stack.yml), at docker compose up. | If empty will use postgres:18.7-alpine3.24 (recommended) as a base for assembling the docker stack: the main database («db», profile «postgres»). |
| `BACKUP_POSTGRES_COMPOSE_IMAGE` | empty (the image of POSTGRES_COMPOSE_IMAGE). | Docker Compose (compose.yml, stack.yml), at docker compose up. | If empty will use the image of POSTGRES_COMPOSE_IMAGE for the bundled backup database («db-backup», profile «backup-db»). |

### Changes and synchronization

| Variable | Default | Read by | What it does |
|---|---|---|---|
| `ACK_MINOR_MS` | 2600. | backend and migrate (env_file), at start. | Time the server has to confirm a small change (checking a step, editing a field) before it is cancelled and nothing is saved, in milliseconds, 500 to 300000. |
| `ACK_MAJOR_MS` | 39000. | backend and migrate (env_file), at start. | The same for a large change (uploading a plan, restoring, deleting many things), 500 to 300000. |
| `SYNC_INTERVAL_S` | 30. | backend and migrate (env_file), at start. | How often every open session asks for changes made on other devices, in seconds, 5 to 60. |
| `OPS_EARLY_REPLY_MS` | 10400. | backend and migrate (env_file), at start. | A change still running after this is answered «in progress» (milliseconds; keep it below GATEWAY_PROXY_TIMEOUT, checked at start). |
| `OPS_FLEX_MS` | 13000. | backend and migrate (env_file), at start. | Extra time the API gives a change on top of ACK_* before it fails it (milliseconds). |
| `OPS_POLL_MS` | 1000. | backend and migrate (env_file), at start. | How often the browser asks for the result of a change in progress (an interval, not a timeout; milliseconds). |
| `OPS_POLL_WINDOW_MS` | 13000. | backend and migrate (env_file), at start. | How long the browser keeps asking after ACK_* (milliseconds, at least OPS_FLEX_MS). |

### Activity log

| Variable | Default | Read by | What it does |
|---|---|---|---|
| `ACTIVITY_LOG_USER_MAX` | 700. | backend and migrate (env_file), at start. | Latest actions kept for each account (the person sees them in Settings). |
| `ACTIVITY_LOG_ADMIN_MAX` | 1000. | backend and migrate (env_file), at start. | Latest entries kept for the administration: the administrator, the server and the attempts without an account. |
| `ACTIVITY_LOG_ADMIN_PER_USER` | 200. | backend and migrate (env_file), at start. | Latest actions of every account shown to the administrator together with the administration's own entries. |

### Files of steps and lines

| Variable | Default | Read by | What it does |
|---|---|---|---|
| `STORAGE_QUOTA_MB` | 10240 (10 GiB). | backend and migrate (env_file), at start. | Space per account, in MiB (1 MiB = 1048576 bytes), 1 to 16777216. |
| `STORAGE_WARN_MB` | 9216 (9 GiB). | backend and migrate (env_file), at start. | Point where the person is warned that the space is running out, in MiB (at most the quota). |

### File storage (S3)

| Variable | Default | Read by | What it does |
|---|---|---|---|
| `S3_ENDPOINT` | REQUIRED | backend and migrate (env_file), at start. | Internal address of the storage (only the API reaches it). |
| `S3_REGION` | us-east-1. | backend, migrate and s3, at start. | Region of the storage (AWS: the bucket's. |
| `S3_BUCKET` | REQUIRED | backend and migrate (env_file), at start. | Bucket: 3 to 63 lowercase letters, digits, «.» or «-». |
| `S3_ACCESS_KEY` | REQUIRED | backend, migrate and s3, at start. | Access key id. |
| `S3_SECRET_KEY` | REQUIRED | backend, migrate and s3, at start. | Secret of the access key. |
| `S3_PREFIX` | empty. | backend and migrate (env_file), at start. | Optional folder inside the bucket for every object (to share a bucket), ending in «/». |
| `S3_FORCE_PATH_STYLE` | true. | backend and migrate (env_file), at start. | Addresses like endpoint/bucket/key (true: bundled service, MinIO, Garage, R2, B2) or bucket.endpoint/key (false. |
| `S3_TIMEOUT_S` | 39. | backend and migrate (env_file), at start. | Longest wait for one request to the storage, in seconds, 5 to 300. |
| `S3_CONDITIONAL_WRITES` | auto. | backend and migrate (env_file), at start. | Conditional writes and deletes (If-None-Match / If-Match) protect objects from being overwritten or deleted by mistake. auto: the start-up self-check finds out whether the storage honours them; on: require them; off:… |
| `S3_DATA_DIR` | /srv/action-plan/s3. | Docker Compose rendering stack.yml. | Folder of the data node for the bundled storage in stack.yml (Swarm). compose.yml always uses ./s3. |

### Database: PostgreSQL

| Variable | Default | Read by | What it does |
|---|---|---|---|
| `COMPOSE_PROFILES` | empty (no bundled service). | Docker Compose itself. | Bundled services (Docker Compose profiles), separated by commas: postgres (the main database), s3 (the file storage), backup (the backup process) and backup-db (its bundled PostgreSQL). |
| `DB_CLIENT` | postgres. | backend and migrate (env_file), at start. | Retired: leave it empty (or postgres). mysql, mariadb or sqlite stop the start with a message. |
| `DB_HOST` | db. | backend and migrate (env_file), at start. | Server of the main database. |
| `DB_PORT` | 5432. | backend and migrate (env_file), at start. | Port of the main database. |
| `DB_NAME` | plan. | backend, migrate and db, at start. | Name of the main database (the bundled «db» service creates it on the first start of its volume). |
| `DB_USER` | plan. | backend, migrate and db, at start. | User of the main database (created by the bundled «db» service on the first start of its volume). |
| `DB_PASSWORD` | REQUIRED | backend, migrate and db, at start. | Password of the main database. |
| `DB_SSL` | false. | backend and migrate (env_file), at start. | Encryption of the connection: false (the internal Docker network), true (encrypted, certificate not verified), require (encrypted and verified) or aws-rds (verified with the bundled Amazon RDS authorities). |
| `DB_SSL_CA_FILE` | empty. | backend and migrate (env_file), at start. | Your own certificate authority for DB_SSL=require: a PEM file mounted in the containers. |
| `DATABASE_URL` | empty. | backend and migrate (env_file), at start. | Alternative: one URL, which wins over DB_HOST, DB_PORT, DB_NAME, DB_USER and DB_PASSWORD. |
| `DB_POOL_MAX` | 10. | backend and migrate (env_file), at start. | Connections per API instance, 1 to 100. |

### Backup PostgreSQL

| Variable | Default | Read by | What it does |
|---|---|---|---|
| `BACKUP_DB_HOST` | empty (backup not available). | backup, at start (and backend, migrate for the copy and the restores). | Server of the backup database. |
| `BACKUP_DB_PORT` | 5432. | backup, at start (and backend, migrate for the copy and the restores). | Port of the backup database. |
| `BACKUP_DB_NAME` | plan_backup. | backup, backend, migrate and db-backup, at start. | Name of the backup database. |
| `BACKUP_DB_USER` | plan. | backup, backend, migrate and db-backup, at start. | User of the backup database; it needs CREATE SCHEMA on its database. |
| `BACKUP_DB_PASSWORD` | REQUIRED | backup, backend, migrate and db-backup, at start. | Password of the backup database. |
| `BACKUP_DB_SSL` | false. | backup, at start (and backend, migrate for the copy and the restores). | Encryption of the connection, as DB_SSL. |
| `BACKUP_DB_SSL_CA_FILE` | empty. | backup, at start (and backend, migrate for the copy and the restores). | Your own certificate authority for BACKUP_DB_SSL=require (a PEM file mounted in the containers). |
| `BACKUP_DATABASE_URL` | empty. | backup, at start (and backend, migrate for the copy and the restores). | Alternative: one URL, which wins over the BACKUP_DB_* fields (a secret. |
| `BACKUP_DEBOUNCE_MS` | 5000. | backup, at start. | Idle time after the last commit before a batch is copied, in milliseconds, 100 to 600000. |
| `BACKUP_MAX_WAIT_MS` | empty (no cap). | backup, at start. | Longest wait under sustained load, in milliseconds (at least BACKUP_DEBOUNCE_MS, up to 86400000). |
| `BACKUP_ALERT_INTERVAL_H` | 6. | backup, at start. | Hours between two e-mails about the same stalled backup (1 to 168), counted from the start of the stall; needs a verified mail server in the administration. |

### Push notifications (optional)

| Variable | Default | Read by | What it does |
|---|---|---|---|
| `VAPID_PUBLIC_KEY` | empty (generated once). | backend and migrate (env_file), at start. | Public VAPID key. |
| `VAPID_PRIVATE_KEY` | empty (generated once). | backend and migrate (env_file), at start. | Private VAPID key, the other half of the pair. |
| `VAPID_SUBJECT` | PUBLIC_APP_URL when it is https. | backend and migrate (env_file), at start. | Contact for the push services (mailto: or https://). |
| `PUSH_ALLOWED_HOSTS` | empty. | backend and migrate (env_file), at start. | More push services than the browsers' own ones (comma separated hosts). |
| `HTTPS_PROXY` | empty. | backend and migrate (env_file), at start. | An outgoing HTTP proxy for the push services, when the server has no direct way out. |

### E-mail and stored secrets

| Variable | Default | Read by | What it does |
|---|---|---|---|
| `SECRETS_KEY` | empty (generated once). | backend, migrate and backup, at start. | Key that encrypts stored secrets, 32 or more characters without spaces. |
| `SECRETS_KEY_FILE` | /run/plan-secrets/key. | backend, migrate and backup, at start. | Where the generated key lives inside the backend containers. |
| `ERROR_MAIL_DAILY_MAX` | 10. | backend (env_file), at start. | Error e-mails the administrator receives in a day (UTC), 0 to 1000; 0 sends none. |

### Advanced

| Variable | Default | Read by | What it does |
|---|---|---|---|
| `LOG_LEVEL` | info. | backend and migrate (env_file), at start. | Detail of the logs of the API. |
| `MAX_UPLOAD_BYTES` | 67108864 (64 MiB). | backend and migrate (env_file), at start. | Largest YAML accepted on upload, in BYTES: the sum of the UTF-8 bytes of every file of a delivery (a single file or all its parts), counted as they arrive and before anything is parsed; 16000 to 536870912. |
| `PLAN_STEPS_MAX` | 1048576. | backend and migrate (env_file), at start. | Steps a plan may have, counting every instance of «repeat», 1 to 16777216. |
| `TRUST_PROXY` | true. | backend and migrate (env_file), at start. | Trust the X-Forwarded-* headers set by the gateway (keep true behind it). |
| `PUID` | the owner of ./s3. | backend, migrate and s3 (compose.yml), at start. | User the API and the «s3» service run as (the owner of the files of ./s3). |
| `PGID` | the group of ./s3. | backend, migrate and s3 (compose.yml), at start. | Group the API and the «s3» service run as. |
| `IP_COUNTRY_FILE` | /app/ipv4-country.csv.gz (the bundled table). | backend and migrate (env_file), at start. | IPv4 → country table used to suggest a language before sign-in (a .csv.gz file mounted in the containers). |

### Secrets from files (Docker secrets, stack.yml)

| Variable | Default | Read by | What it does |
|---|---|---|---|
| `ADMIN_PASSWORD_FILE` | empty. | backend and migrate (env_file), at start. | File with ADMIN_PASSWORD. |
| `INITIAL_USER_PASSWORD_FILE` | empty. | backend and migrate (env_file), at start. | File with INITIAL_USER_PASSWORD. |
| `JWT_SECRET_FILE` | empty. | backend and migrate (env_file), at start. | File with JWT_SECRET. |
| `DB_PASSWORD_FILE` | empty. | backend and migrate (env_file), at start. | File with DB_PASSWORD. |
| `DATABASE_URL_FILE` | empty. | backend and migrate (env_file), at start. | File with DATABASE_URL. |
| `S3_ACCESS_KEY_FILE` | empty. | backend and migrate (env_file), at start. | File with S3_ACCESS_KEY. |
| `S3_SECRET_KEY_FILE` | empty. | backend and migrate (env_file), at start. | File with S3_SECRET_KEY. |
| `GATEWAY_SECRET_FILE` | empty. | backend and migrate (env_file), at start. | File with GATEWAY_SECRET. |
| `VAPID_PRIVATE_KEY_FILE` | empty. | backend and migrate (env_file), at start. | File with VAPID_PRIVATE_KEY. |
| `BACKUP_DB_PASSWORD_FILE` | empty. | backup, at start (and backend, migrate for the copy and the restores). | File with BACKUP_DB_PASSWORD. |
| `BACKUP_DATABASE_URL_FILE` | empty. | backup, at start (and backend, migrate for the copy and the restores). | File with BACKUP_DATABASE_URL. |

<!-- env-reference:end -->
