# Installing, operating and rolling back Action Plan

> **Golden rules.** Keep your own copy of `.env` (it holds the passwords) and let only the owner
> of the server read it: `chmod 600 .env`; `example.env` holds placeholders only, protect any copy
> of it the same way once it holds real values. **Never run `docker compose down -v`**: it deletes the volumes, i.e. the
> database. **Never delete `./s3`**: it holds every photo and document.

## Installing a new, empty instance (REQ_INSTANCE_NEW)

A new installation starts with an empty PostgreSQL and an empty S3 bucket of its own. Nothing is
migrated from any other installation (its database stays where it is, untouched).

1. Docker with Compose v2.20 or newer; about 6 GB free for the build (the build cache can be
   removed afterwards). The checks of the build run 2 workers at a time (`TEST_MAX_WORKERS`) and need
   at least 2 CPU cores and 4 GB of memory; on a smaller server, build on another machine and copy the
   images (step 6).
2. Unpack the delivery, then:

   ```bash
   cp example.env .env && chmod 600 .env     # every setting documented, with generic values
   ```

   Change at least every `change-this…` value (`ADMIN_PASSWORD`, `INITIAL_USER_PASSWORD`,
   `DB_PASSWORD`, `S3_SECRET_KEY`, `BACKUP_DB_PASSWORD`), `ADMIN_USERNAME`, `INITIAL_USER_USERNAME`,
   `ALLOWED_HOSTS`, `PUBLIC_APP_URL`, `TZ` and, behind a proxy, `TRUSTED_PROXIES`. Leave `JWT_SECRET`,
   `GATEWAY_SECRET`, `SECRETS_KEY` and the VAPID keys empty: they are generated once. Keep a copy of
   the result (never in a repository: `.gitignore` excludes `.env`).
3. Build and start (every image runs its tests while it is built: a failing test produces no image):

   ```bash
   docker compose up -d --build
   docker compose ps          # gateway, app, backend healthy; migrate exited (0)
   ```

4. Check: `curl -fsS http://localhost:8080/gateway-health` and `curl -fsS http://localhost:8080/api/health`
   (`"db":"up","storage":"up"`), then sign in at `PUBLIC_APP_URL`.
5. Optionally free the build space (the images in use are kept):

   ```bash
   docker builder prune -f
   docker image prune -f --filter label=org.action-plan.stage=build
   ```

6. Building elsewhere: `docker compose build` on the build machine, then (the images are tagged
   with the version of the app, the `version` of `src/package.json`, unless `IMAGE_TAG` says otherwise)
   `TAG=$(node -p "require('./src/package.json').version")` and
   `docker save action-plan-gateway:$TAG action-plan-app:$TAG action-plan-backend:$TAG action-plan-s3:$TAG | gzip > action-plan-images.tar.gz`,
   copy it (check its SHA-256 before and after: `sha256sum action-plan-images.tar.gz`), and on the server
   `gunzip -c action-plan-images.tar.gz | docker load` and `docker compose up -d --no-build`.

`migrate` runs once before the API (schema, administrator, first user, gateway key, bucket). It can
be repeated safely: on an initialized database it changes nothing.

## Everyday operation

| Task | Command |
|---|---|
| State and health | `docker compose ps` · `docker compose logs -f --tail 100 backend gateway` |
| Stop / start (keeps every volume) | `docker compose stop` / `docker compose start`; `docker compose down` (without `-v`) |
| More instances | `APP_REPLICAS` / `BACKEND_REPLICAS` in `.env`, then `docker compose up -d` |
| Change a setting | edit `.env`, then `docker compose up -d` (recreates what changed) |
| Effective gateway configuration | `docker compose exec gateway nginx -T` |
| Commands of the API | `docker compose exec backend node server.mjs <command>` (`check <file>`, `uid 5`, `db:export`, `db:import`, `docs`) |
| Smoke tests of the running stack | `SMOKE_URL=http://localhost:8080 SMOKE_USER=… SMOKE_PASSWORD=… node src/backend/test-docker/smoke/stack.mjs` |

Backups: the backup process copies every committed transaction of the main database to the
separate backup PostgreSQL. It is **off** after installing: turn it on in Administration → Backup
(typing `BACKUP_DB_NAME`), which makes one full copy; the copy is rebuilt only by turning it off and on
again. In addition, keep regular copies of `./s3` together with a database dump
(`docker compose exec backend node server.mjs db:export > backup.json`), and your `.env`.

## Updating to a new revision

```bash
cp .env ~/action-plan.env.$(date +%F)     # your copy first
# replace every file of the delivery EXCEPT .env and s3/
docker compose build                      # tests run; nothing is replaced if one fails
docker compose up -d                      # migrate runs first, then the API, then the gateway
```

## Rollback

Keep the images of the revision in use before updating: they are tagged with `IMAGE_TAG`.

1. Before an update, tag the running images (`TAG` is the version in use, see step 6 above):
   `for s in gateway app backend s3; do docker tag action-plan-$s:$TAG action-plan-$s:$TAG-previous; done`.
2. To go back: set `IMAGE_TAG=<that version>-previous` in `.env` and `docker compose up -d --no-build`.
3. If the new revision migrated the schema, restore the database from the backup taken before the
   update (the backup area's restore, or `db:import` of the dump) **before** starting the previous
   images: an older API refuses a schema it does not know.
4. Keep a copy of the configuration of the proxy in front (and of the previous server, which stays
   intact until the new version is verified) so the public address can be switched back.

## Cache of the tests inside the images

The Dockerfiles run the suite in a `test` stage and the build depends on its result
(`COPY --from=test /qa/tests-passed`), so BuildKit cannot skip the tests. BuildKit reuses a stage
whose inputs did not change: when neither the sources nor the lockfile changed, the cached result
belongs to the same revision. To force a fresh run (for example to prove that the tests ran):

```bash
docker compose build --build-arg TEST_RUN_ID="$(date +%s)"     # or: docker compose build --no-cache
docker compose build --progress=plain backend 2>&1 | tee build-backend.log   # keep the log
```

Every final image carries the marker of its tests at `/usr/share/action-plan/*-tests-passed`.
More in [testing.md](testing.md).
