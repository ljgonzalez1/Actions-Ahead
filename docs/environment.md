# Environment and addresses of Action Plan v0.8.3

AP2_ENV_GUIA, AP2_ENV_EJEMPLO, AP2_URL_SERVICIOS, AP2_API_CADENA, AP2_API_RUTA, AP2_RED_PANEL and the
owner's item «Completar y documentar el template de entorno».

- **`example.env`** (root of the delivery) documents every variable read by v0.8.3 and its deployment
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

**What the administration can change (AP2_RED_PANEL).** Administration → Network edits three lists
without touching `.env`: the allowed hosts (`ALLOWED_HOSTS`), the addresses of the API
(`PUBLIC_API_URL`) and the CORS origins (`CORS_ORIGINS`). A list saved there replaces the one of
`.env` until it is restored; every API replica reads it again within 15 s, and the site server
learns it from the API. `API_BASE_PATH`, the trusted proxies of the gateway and the cookie stay in
`.env` only: the API belongs to its database.

The complete list with defaults is `example.env`; the timeouts are explained in
[timeouts.md](timeouts.md).

## Public addresses and internal hosts (AP2_URL_SERVICIOS)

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

### The fallback chain (AP2_API_CADENA)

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

### The API under another path (AP2_API_RUTA)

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
(AP2_API_GUIA, [docs/api](api/README.md)).

## Site name and language (AP2_PORTADA_IDIOMA)

The home page and the metadata of the site follow the visitor's language (Spanish, English,
Portuguese, French), and the visitor can change it. For each language the site uses
`SITE_NAME_<LANGUAGE>` / `SITE_DESCRIPTION_<LANGUAGE>` when set, otherwise `SITE_NAME` /
`SITE_DESCRIPTION`, otherwise the app's own texts in that language.

## Activity log (AP2_LOG_RODANTE)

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

## Checking a configuration

```bash
docker compose config                      # the values Compose will use (interpolated)
docker compose run --rm migrate            # loads the settings: a wrong value stops with its name
docker compose exec gateway nginx -T       # the effective nginx configuration
```
