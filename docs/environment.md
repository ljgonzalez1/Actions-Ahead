# Environment and addresses of Action Plan 8

AP2_ENV_GUIA, AP2_ENV_EJEMPLO, AP2_URL_SERVICIOS and the owner's item «Completar y documentar el
template de entorno».

- **`template.env`** (root of the delivery) documents every variable read by v8 and its deployment
  services: purpose, default, allowed values and units, when it is required, when to fill it or
  leave it empty, and the example credentials to replace (they all start with `change-this`).
  Its base case is a working installation on one host; commented variants follow.
- **`.env`** is the file of the installation: the same settings as the base case of `template.env`
  with example values. Keep it `chmod 600`, keep your own copy somewhere safe, and protect copies
  of either file once they hold real values.
- `src/backend/test/env-inventory.test.ts` scans the code, `compose.yml`, `stack.yml`, the gateway's
  template, the entrypoints and the Dockerfiles, and fails when a variable that is read is missing
  from `template.env`, when `template.env` documents a variable nobody reads, or when `.env` and
  `template.env` do not have the same settings.

## Who reads what, and when

| Component | Reads | When |
|---|---|---|
| Docker Compose | `${…}` of `compose.yml` from the shell and then `.env` (or `--env-file`); `COMPOSE_PROFILES` | every `docker compose` command |
| `backend`, `migrate` | the whole `.env` (`env_file`), plus `GATEWAY_KEY_FILE` and `GATEWAY_REQUIRED` set by compose.yml | at start (run time) |
| `app` (site server) | `ALLOWED_HOSTS`, `PUBLIC_APP_URL`, `PUBLIC_API_URL`, `SITE_NAME`, `SITE_DESCRIPTION`, `ALLOW_AI_CRAWLERS`, `ALLOW_INDEXING`, `TZ` (none of the passwords) | at start (run time) |
| `app` image | `BUILD_ID` (build argument) | build time |
| `gateway` | `GATEWAY_*`, `TRUSTED_PROXIES`, `TZ` (compose.yml passes them with defaults), `BACKEND_UPSTREAM`, `APP_UPSTREAM` (internal) | at start: `12-gateway-key.envsh` checks them, then the template is rendered |
| `s3` | `S3_ACCESS_KEY` → `ROOT_ACCESS_KEY`, `S3_SECRET_KEY` → `ROOT_SECRET_KEY`, `S3_REGION`, `PUID`, `PGID`, `TZ` | at start |
| `db` | `DB_NAME`, `DB_USER`, `DB_PASSWORD` → `POSTGRES_*` | first start of an empty volume only |
| Docker Swarm (`stack.yml`) | the `${…}` values rendered with `docker compose --env-file .env -f stack.yml config`; secrets from `docker secret` | at deploy time |

**Precedence.** For the `${…}` of `compose.yml`: a variable exported in the shell that runs
`docker compose` wins over `.env`, and `.env` wins over the default written after `:-` in
`compose.yml`. Inside `backend`/`migrate`, the `environment:` of compose.yml wins over `env_file`.
In the API, an empty value means «not set» (the default applies); out-of-range numbers are kept
inside their bounds; a value that cannot work stops the start with a message that names the
setting. `NAME_FILE` (Docker secrets) replaces `NAME`; setting both stops the start.

The complete list with defaults is `template.env`; the timeouts are explained in
[timeouts.md](timeouts.md).

## Public addresses and internal hosts (AP2_URL_SERVICIOS)

| Kind | Settings | Seen by |
|---|---|---|
| Public address of the site | `PUBLIC_APP_URL` (`https://plan.example.com`, a path allowed) | browsers, e-mails, shared links `{PUBLIC_APP_URL}/shr/{token}`, robots/sitemap |
| Public origin of the API | `PUBLIC_API_URL` (empty = the site's origin; else `https://api.example.com`, no path) | browsers (written into the page by the site server), external clients |
| Hosts allowed | `ALLOWED_HOSTS` (must include both hosts; checked at start) | gateway → API and site (421 otherwise) |
| Internal service hosts | `DB_HOST=db`, `S3_ENDPOINT=http://s3:7070`, `backend:3001`, `app:3000` (Swarm: `tasks.backend:3001`) | only the Docker networks |

The site server writes `<meta name="ap-api-base" content="…">` and adds the API's origin to
`connect-src` and `img-src` of its Content-Security-Policy; the browser sends every `/api/…`
request there with `credentials: 'include'`. The same images work for every topology: the
addresses are read at run time.

### Same origin (base case: one proxy in front)

```
PUBLIC_APP_URL=https://plan.example.com
PUBLIC_API_URL=
SESSION_COOKIE_SAMESITE=lax
ALLOWED_HOSTS=plan.example.com
```

Everything (`/`, `/api/`, `/shr/`) goes to the gateway (`HOST_PORT`). CORS is not involved.

### API on another origin of the same site

```
PUBLIC_APP_URL=https://plan.example.com
PUBLIC_API_URL=https://api.example.com
SESSION_COOKIE_SAMESITE=lax
ALLOWED_HOSTS=plan.example.com,api.example.com
```

Both names reach the gateway (or two gateways). The cookie `SameSite=Lax` travels because both
hosts are the same *site* (`example.com`).

### API on another site

```
PUBLIC_APP_URL=https://plan.example.com
PUBLIC_API_URL=https://api.example.net
SESSION_COOKIE_SAMESITE=none
ALLOWED_HOSTS=plan.example.com,api.example.net
```

Browsers send cross-site cookies only with `SameSite=None; Secure`, so HTTPS is required on both
(checked at start). With `lax` and different sites the start logs a warning (the session cookie
would not reach the API).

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
  with the certificates of both names, send `X-Forwarded-Proto: https`, and list that proxy in
  `TRUSTED_PROXIES`. The gateway and the services speak plain HTTP inside the Docker networks.

### An external client

```bash
# A token is created by the person in Settings → Apps (or POST /api/auth/token)
curl -H "Authorization: Bearer $TOKEN" https://api.example.com/api/plan
# A change carries an identifier: a retry with the same one is never applied twice
curl -X POST -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
     -H "X-Op-Id: $(uuidgen | tr -d -)" -d '{"rev": 12, "ops": []}' https://api.example.com/api/plan/edit
```

The API contract (revisions, operations, errors, limits) is documented by the API area
(AP2_API_GUIA).

## PostgreSQL: main and backup

- Main: `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `DB_SSL`, `DB_SSL_CA_FILE`,
  `DB_POOL_MAX`, or `DATABASE_URL` (wins over the separate fields). Bundled: profile `postgres`,
  host `db` on the internal network `data`. External: remove `postgres` from `COMPOSE_PROFILES`,
  point `DB_HOST` to it and choose `DB_SSL` (`require` with your CA, `aws-rds` for Amazon RDS).
- Backup: a second, separate PostgreSQL with its own connection (`BACKUP_*`), defined by the backup
  area; its variables join `template.env` with the same rules (the inventory test lists any that
  are missing).
- PostgreSQL is the only engine: `DB_CLIENT=mysql|mariadb|sqlite` or a `mysql://` URL stops the
  start with the setting to change.

## S3: bundled or external

- Bundled (profile `s3`): versitygw writes every object as a file of `./s3` (a folder of the host,
  not a volume). `S3_ENDPOINT=http://s3:7070`, any two keys.
- External (AWS S3, Cloudflare R2, Backblaze B2, MinIO, Garage): remove `s3` from
  `COMPOSE_PROFILES`; `S3_ENDPOINT=https://…` (TLS), `S3_REGION`, the bucket and keys, and
  `S3_FORCE_PATH_STYLE=false` for AWS.

## Mail

The mail settings move to the administration panel in v8 (saved and tested there by the
administrator); `SMTP_*`, `MAIL_FROM*`, `ADMIN_EMAIL` and `PASSWORD_RESET_ENABLED` disappear from
`template.env` when that change is merged (the inventory test makes sure both go together).

## Checking a configuration

```bash
docker compose config                      # the values Compose will use (interpolated)
docker compose run --rm migrate            # loads the settings: a wrong value stops with its name
docker compose exec gateway nginx -T       # the effective nginx configuration
```
