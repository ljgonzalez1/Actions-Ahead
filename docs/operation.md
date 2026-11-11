# Installing, operating and rolling back Action Plan 8

> **Golden rules.** Keep your own copy of `.env` (it holds the passwords) and let only the owner
> of the server read it: `chmod 600 .env`; protect copies of `template.env` the same way once
> they hold real values. **Never run `docker compose down -v`**: it deletes the volumes, i.e. the
> database. **Never delete `./s3`**: it holds every photo and document.

## Installing a new, empty instance (AP2_INSTANCIA_NUEVA)

v8 starts from a new installation: an empty PostgreSQL and an empty S3 bucket of its own. Nothing
is migrated from v6 or v7 (their database stays where it is, untouched).

1. Docker with Compose v2.20 or newer; about 6 GB free for the build (the build cache can be
   removed afterwards). The tests of the build run 2 workers at a time (`TEST_MAX_WORKERS`); on an
   LXC of 2 cores and 2 GB they are slow and may not fit next to a running stack (not verified on
   such a machine): build on another machine and copy the images (step 6).
2. Unpack the delivery, then:

   ```bash
   cp template.env .env && chmod 600 .env     # or use the .env delivered, already with example values
   ```

   Change at least every `change-this…` value (`ADMIN_PASSWORD`, `INITIAL_USER_PASSWORD`,
   `DB_PASSWORD`, `S3_SECRET_KEY`), `ADMIN_USERNAME`, `INITIAL_USER_USERNAME`, `ALLOWED_HOSTS`,
   `PUBLIC_APP_URL`, `TZ` and, behind a proxy, `TRUSTED_PROXIES`. Keep a copy of the result.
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

6. Building elsewhere: `docker compose build` on the build machine, then
   `docker save action-plan-gateway:8 action-plan-app:8 action-plan-backend:8 action-plan-s3:8 | gzip > ap8-images.tar.gz`,
   copy it (check its SHA-256 before and after: `sha256sum ap8-images.tar.gz`), and on the server
   `gunzip -c ap8-images.tar.gz | docker load` and `docker compose up -d --no-build`.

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

Backups: the main database is copied to the separate backup PostgreSQL by the backup process
(backup area). In addition, keep regular copies of `./s3` together with a database dump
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

1. Before an update, tag the running images: `for s in gateway app backend s3; do docker tag action-plan-$s:8 action-plan-$s:8-previous; done`.
2. To go back: set `IMAGE_TAG=8-previous` in `.env` and `docker compose up -d --no-build`.
3. If the new revision migrated the schema, restore the database from the backup taken before the
   update (the backup area's restore, or `db:import` of the dump) **before** starting the previous
   images: an older API refuses a schema it does not know.
4. Keep a copy of the configuration of the proxy in front (and of the previous LXC, which stays
   intact until v8 is verified) so the public address can be switched back.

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
