# Several hosts: Docker Swarm (REQ_REPLICAS, REQ_INPUT_REDUNDANT)

`stack.yml` deploys Action Plan on a Docker Swarm cluster: independent replicas of the site
(`app`) and of the API (`backend`) that Swarm spreads over the nodes, two gateways, health checks,
rolling updates with rollback, secrets, and `migrate` as a one-shot job. `compose.yml` stays the
simpler choice for one host.

> **What was verified.** `stack.yml` was rendered with `docker stack config` and the values of
> `.env` (syntax, interpolation, `replicated-job`, secrets as `*_FILE`). The behaviour of replicas sharing one
> PostgreSQL and one S3 (sessions, changes with identifiers, shared links, one instance stopped
> under traffic) was verified with compose.yml on one host and with two API instances in the
> integration tests. **A multi-host deployment, the failover of a host and of an external balancer
> were NOT verified** (no cluster was available): run the checks of «Before switching traffic»
> on your own cluster first.

## Where every piece of state lives

| State | Where | Shared by the replicas |
|---|---|---|
| Accounts, sessions (JWT signed with the secret of the database or `JWT_SECRET`), plans, revisions, results of changes (`X-Op-Id`), shared links, notes | main PostgreSQL | yes |
| Files and thumbnails | S3 (bundled versitygw on one node, or external) | yes |
| Gateway key | Docker secret `action_plan_gateway_key` | yes |
| Readable YAML backups per replica (`./data/tasks.<user>.yaml`) | **not used**: they could not stay aligned across hosts; the backup is the separate PostgreSQL of the backup area | — |
| Browser caches, offline queue | each device | — |

Nothing is kept on the disk of an `app` or `backend` replica (their file systems are read only),
so a request can be answered by any replica and losing one loses nothing.

## Readiness, liveness and ordered shutdown

- **Readiness.** The API listens only after the database is reachable and migrated (it waits up to
  3 minutes for `migrate`). A task joins the routing mesh only once its health check passes
  (`/api/health`: database up; `/healthz` for the site). The gateways resolve `tasks.backend` and
  `tasks.app` every 10 s and stop sending to a task that fails (`max_fails=3`, `fail_timeout=10s`);
  a request that could not be sent goes to another task (`proxy_next_upstream`, never for changes).
- **Liveness.** A task whose health check fails 5 times in a row (15 s apart) is replaced.
- **Rolling update.** One task at a time, the new one first (`order: start-first`), rolled back when
  it does not become healthy within 30 s.
- **Ordered shutdown.** On `SIGTERM` the API stops accepting, finishes the requests in flight
  (13 s, `SERVER.shutdownGraceMs`) and closes its pool; Swarm waits `stop_grace_period` (20 s). A
  change interrupted anyway is not lost: the browser asks for it with its identifier and the API
  never applies one twice.

## Deploying

1. **Images.** Build with compose.yml (the tests run inside the build: a failing test produces no
   image), tag and push them to a registry every node can reach, and set `REGISTRY=registry.example.com/`
   in `.env`:

   ```bash
   docker compose build
   TAG=$(node -p "require('./src/package.json').version")   # the version of the app
   for s in gateway app backend s3; do
     docker tag action-plan-$s:$TAG registry.example.com/action-plan-$s:$TAG
     docker push registry.example.com/action-plan-$s:$TAG
   done
   ```

2. **Secrets** (once; never in a file of the repository):

   ```bash
   printf '%s' 'a long password'        | docker secret create action_plan_admin_password -
   printf '%s' 'another password'       | docker secret create action_plan_db_password -
   printf '%s' 'action-plan-files'      | docker secret create action_plan_s3_access_key -
   printf '%s' 'a long secret'          | docker secret create action_plan_s3_secret_key -
   openssl rand -base64 48 | tr -dc 'A-Za-z0-9_-' | head -c 48 | docker secret create action_plan_gateway_key -
   openssl rand -base64 48 | docker secret create action_plan_jwt_secret -
   printf '%s' 'a third password'       | docker secret create action_plan_backup_db_password -
   openssl rand -base64 48 | tr -dc 'A-Za-z0-9_-' | head -c 48 | docker secret create action_plan_secrets_key -
   ```

   `action_plan_secrets_key` encrypts the SMTP password saved in the mail panel (`SECRETS_KEY_FILE`
   points to it in `stack.yml`): keep a copy, because a new key makes the saved password unreadable
   (it must then be saved again in the panel).

   In `.env` leave `ADMIN_PASSWORD`, `DB_PASSWORD`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`,
   `GATEWAY_SECRET`, `JWT_SECRET`, `BACKUP_DB_PASSWORD` and `SECRETS_KEY` **empty**: the services read the secrets as `*_FILE`
   (setting both stops the start with a message).

3. **Data node.** The bundled PostgreSQL and S3 keep their data on one node:
   `docker node update --label-add action-plan.data=true <node>`. For real redundancy use a
   managed PostgreSQL (with its own failover) and an external S3, and remove the `db` and `s3`
   services from the stack.

4. **Deploy** (`docker stack` does not read `.env` by itself: every line is exported whole, so
   values with spaces such as `SITE_NAME=Plan de acción` keep them):

   ```bash
   sh -c 'while IFS= read -r l; do case "$l" in ""|"#"*) continue;; esac; export "$l"; done < .env
          docker stack config -c stack.yml > /tmp/stack.check.yml   # what will be deployed
          docker stack deploy -c stack.yml action-plan'
   docker stack services action-plan
   ```

   `migrate` is a `replicated-job`: it runs once per deploy (retried on failure). `backup` (one
   replica; its health is the age of `/tmp/plan-backup.alive`) and `db-backup` (on the data node)
   are part of the stack; remove them to run without the backup.

## A redundant entrance (REQ_INPUT_REDUNDANT)

One gateway, one external balancer or two containers on the same host do **not** survive the loss
of a host. What each environment needs:

| Environment | Entrance | Survives |
|---|---|---|
| One host (compose.yml, the initial LXC) | the gateway on `HOST_PORT` behind the existing proxy | the loss of a replica or of a process; **not** the loss of the host |
| Swarm, 2+ nodes, cloud | a redundant managed load balancer (it is redundant itself) with a health check on `/gateway-health` of each node's `HOST_PORT` | the loss of a gateway, of a node |
| Swarm, 2+ nodes, own network | two proxies (or the nodes themselves) with **keepalived** sharing a virtual IP (VRRP), each checking `/gateway-health` locally; DNS points to the VIP | the loss of a proxy or of a node, if the VIP moves |
| DNS only (two A records) | not a failover: clients keep the dead address until their cache expires | — |

The two gateways of `stack.yml` (`GATEWAY_REPLICAS=2`, spread over the nodes) publish
`HOST_PORT` through the routing mesh, so every node answers on it and reaches a healthy gateway.
TLS and the routes stay the same on every path: terminate TLS in the balancer or proxy with the
same certificate, and keep the same `ALLOWED_HOSTS`, `PUBLIC_APP_URL` and `TRUSTED_PROXIES`.

### Before switching traffic

1. `curl -fsS http://<node>:<HOST_PORT>/gateway-health` on every node, and `/api/health` through
   the public name (database and storage `up`).
2. Sign in, change something, and repeat the reads while stopping one `backend` task
   (`docker service scale action-plan_backend=1`, then back): the session continues.
3. Drain a node (`docker node update --availability drain <node>`) during traffic and measure the
   time until the public URL answers again; then reactivate it.
4. Stop the active balancer or proxy (or its keepalived) and measure the failover time from outside.
5. Record the results; repeat after every change of the entrance.
