# Action Plan v8: multi-host high availability

This is a **new-install** deployment path. Docker Compose in `compose.yml` remains a convenient **single-host** deployment and is not host-fault tolerant. `swarm/stack.yml` is the multi-host production topology. The TLS edges are separate from Swarm's API/web replicas. An external PostgreSQL HA cluster and durable HTTPS S3-compatible store are required. **Swarm does not replicate PostgreSQL or S3.** Their failover/backup/recovery must be arranged independently.

## Architecture and fault boundaries

```text
                              PUBLIC DNS (VIP or resilient external ingress)
                                                  |
                                   Host-level VRRP VIP / dual L7 balancers
                                         /                   \
                                EDGE HOST A               EDGE HOST B
                              :443 TLS gateway           :443 TLS gateway
                                \                           /
                        encrypted Docker overlay / service discovery
                              /                 |                  \
                        API replica A     API replica B...        Web replicas
                               \              |                 /
                         external shared PostgreSQL (TLS verified)
                         external shared S3 (HTTPS, durable objects)
```

* Three or more independent Swarm managers are needed for quorum. API and web replicas default to three each, limited to one replica of each service per node. At least two **separate hosts** must be labelled as edge nodes (`actionplan.edge=true`). Do not count multiple containers on one machine as independent hosts.
* The `gateway` is a **global** Swarm service on edge nodes, each listening on its own host port 443 with a certificate and key mounted via Docker secrets; all public traffic must reach one of these edge nodes through a redundant VIP or provider-managed redundant L7 frontend. `swarm/keepalived/` is a sample of one possible VIP strategy. The **VIP is not created by Swarm**. An unconfigured single reverse proxy remains a single point of failure.
* Only the edge gateway exposes a host port. API/web have no externally published ports. Service names `api` and `web` resolve across the encrypted attachable overlay and their backing PostgreSQL/S3 are shared between hosts. Distinct application processes do not store canonical state on local disks; no per-API YAML backup is written in this mode. A separate external backup service is still needed for PostgreSQL and object storage.
* Healthchecks: gateway TLS `GET /gateway-health` (liveness), web `GET /readyz` (checks build asset), API `GET /api/live` (liveness) and `/api/ready` (PostgreSQL-backed readiness). Gateway routes `/api/` to the API and `/shr/` to the web application. Keepalived health check additionally verifies readiness of **both** upstreams via the local gateway. An unhealthy edge relinquishes the VIP after the configured fall count.
* Revisions are fixed by `repository@sha256:<digest>`. Updates roll one service task at a time with rollback on failure and `stop-first` where one replica per node or an exclusive host port prevents `start-first`. In-flight requests have an API grace period (`SHUTDOWN_GRACE_MS`, default 110 s), service stop grace 120 s. The browser must preserve a request's `X-Op-Id` across network failures; the persisted operation receipt, PostgreSQL transaction and request hash prevent duplicate application after a healthy replica takes over. Avoid incompatible database migrations while old and new API revisions coexist.

## Prerequisites

1. At least three reachable Swarm-capable Linux hosts with container runtimes of compatible versions; at least three healthy manager nodes and two independent edge nodes. Enable Swarm overlay and manager ports **only between trusted hosts** (Docker documented ports 2377/TCP, 7946/TCP+UDP and 4789/UDP). Harden their firewalls and TLS trust. Give each node a distinct failure domain if possible.
2. A reliable external PostgreSQL hostname with a verified TLS certificate, matching `DB_HOST`, `DB_SSL=require` (or `aws-rds`), credentials for a **new** database, enough capacity for all replicas' connection pools, transactional backups and a separate recovery plan. A single external PostgreSQL host remains a failure point even if API/web/gateway are redundant. Private CA: set `DB_SSL_CA_FILE` to its absolute path on the deployment manager; `node swarm/deploy.mjs secrets` distributes it as a Docker secret and mounts it to API and migration tasks as `/run/secrets/db_ca`. Do **not** set `DB_SSL=true`, which disables certificate verification.
3. A redundant S3-compatible HTTPS endpoint, bucket and least-privilege credentials for this new instance; ensure an external S3 endpoint is resolvable and reachable from every API host. The application tolerates individual S3 read failures, but file uploads require storage availability.
4. DNS name(s) whose public TLS certificate(s) cover `PUBLIC_URL` and, if separate, `API_PUBLIC_URL`; certificate and key must exist only on the manager used to provision Docker secrets and are distributed by Swarm. If using separate API/frontend hostnames, route both through redundant entry nodes. Do not expose the internal port 8080 or API port 3001.
5. A locally backed-up `.env` (mode 600), with **real values** replacing example placeholders. `example.env` includes a dedicated Swarm example section. The deployment CLI uses `App/.env` by default, overridable via `AP_ENV_FILE`; all required secret values are converted to versioned Docker secrets and not embedded in service environment variables, stack YAML, command arguments, or images. Store `.swarm/secrets.json` mode 600 in a backup of the manager; it tracks secret names and keyed fingerprints, **not secret values**. Store your original `.env` in a secure secret manager too.
6. Images for API, web and gateway built from **the same tested source revision** and pushed to a registry accessible by all Swarm nodes. Supply immutable SHA-256 digests for all three `SWARM_*_IMAGE` values. This CLI cannot itself build, sign, audit or publish the images.

## Creation and deployment (Swarm manager)

```sh
cd App
chmod 600 .env
npm run test:infra
npm run check:docs
npm run typecheck
npm run test
npm audit

# Create a Swarm and join the other managers/workers according to Docker's instructions.
docker node ls
docker node update --label-add actionplan.edge=true <edge-host-a>
docker node update --label-add actionplan.edge=true <edge-host-b>

# Confirm all .env inputs and immutable image digests first.
node swarm/deploy.mjs preflight
node swarm/deploy.mjs secrets
node swarm/deploy.mjs config > /tmp/action-plan-stack-reviewed.yml
# Inspect the rendered configuration for unexpected plaintext credentials.

# Fresh installation ONLY. Runs migrations and bootstrap once as a one-shot Swarm service.
node swarm/deploy.mjs migrate
node swarm/deploy.mjs deploy
node swarm/deploy.mjs verify
```

`config` needs existing Docker secrets; never run `secrets` from multiple managers concurrently. The secret manifest is atomic per-manager but **not a distributed coordination lock**. Only a single designated deployment operator should run deployment/migration at any time. Secret rotation creates a new Swarm secret name, deploys updated services and leaves old secret versions for deliberate post-rollout cleanup. **Never delete an old secret during a running rollback.** Database schemas must be additive/compatible across rolling revisions or updated under an explicit maintenance window. `migrate` refuses to target a running API unless `AP_APPROVE_LIVE_MIGRATION=YES`; that override is not a schema-compatibility guarantee.

Readiness requires PostgreSQL but not S3 so an S3 outage does not take the plan offline. Verify `docker service ls`, `docker service ps <stack>_api`, `docker service ps <stack>_web`, `docker service ps <stack>_gateway` and application logs. `verify` checks expected running task counts on **distinct hosts** and public URLs. Container health checks, DNS, certificate chain and application behavior must also be verified externally. `verify` is not a simulated host-failure test.

## Redundant public ingress / VIP

`swarm/keepalived/check-edge.sh` verifies a local TLS gateway and both upstreams using `curl --resolve`, which preserves the intended SNI and verifies the full certificate chain (no insecure `-k`). The sample VRRP config in `swarm/keepalived/keepalived.conf.example` contains placeholders; copy it to each edge host and replace interface name, own private IP, peer IP and virtual IP/CIDR. Choose different priorities and test whether VRRP unicast, L2/VIP ownership, neighbor discovery and your network/provider firewalls permit failover. Some cloud networks **do not support VRRP**; use provider-managed redundant load balancers or external DNS/load-balancer failover with health probing and documented TTL instead. Ensure the public `PUBLIC_URL` and optional `API_PUBLIC_URL` resolve to that redundant ingress, **not** one edge host.

The host-level health check does **not** turn the other edge into the active endpoint by itself. Set up `keepalived` on each edge host, run the script as root-owned 0755, configure its environment (`AP_HEALTH_HOST`, `AP_HEALTH_PORT`) and enable the Keepalived unit with your OS. Check that a secondary host acquires the VIP when the primary edge service, process or entire host fails. Check failback, DNS, TLS, cookies and `X-Op-Id` recovery. Real failover latency depends on VRRP and network; no guaranteed failover duration is claimed.

## Recovery, rollback, and test plan

1. Before routing public traffic, record the exact image digests, schema revision, real TLS certificate and endpoints, user/session IDs for test accounts and a **verified external PostgreSQL backup and S3 backup**. Ensure only the new instance is touched. If migrating a live revision, confirm old/new schema compatibility and maintenance barriers.
2. With a test account, authenticate through each reachable edge host (use `curl --resolve <domain>:443:<edge-ip>`). Test `/readyz`, `/api/ready`, `/api/health`, login, plan read/write, private S3 object and `/shr/{token}` reload. On a split origin, test CORS preflight and credentialed cookie plus bearer clients from an independent HTTPS origin; no wildcard cookie credentials are permitted.
3. Issue concurrent writes from two sessions against the same revision and verify that one conflict is returned or the update is serialized; retry one persisted operation with its original `X-Op-Id`. Remove a running API replica while it is processing and verify receipt recovery. Fail an edge gateway, then **shut down an entire edge host**; repeat against the public DNS/VIP with no manual target change. This is the required **AP2_ENTRADA_REDUNDANTE acceptance test**.
4. Roll out a new immutable image gradually; ensure sessions remain valid and there are no duplicated or missing applied operations. Deliberately deploy a broken healthcheck in staging and verify Swarm rollback. Record downtime and failure recovery, then re-enable the host. This tests topology, not only manifest syntax.
5. To roll back an app-only revision, deploy previously approved immutable image digests and confirm prior schema compatibility before doing so. A database restore requires its own coordinated backup/restore runbook, an epoch change and explicit review of offline queues. Do not automatically restore data or delete volumes while rolling back code.
6. Never run `docker compose down -v` on the original or new production data. Do not call `AP2_FIN` complete until real multihost failover, backups, external TLS/S3 and device tests are recorded.

**Known limitation:** This repository provides a reproducible Swarm topology, secrets and tests, but does not provision a physical cluster, external HA database or S3, DNS, VIP, certificates or provider load balancer. End-to-end host-failover proof must take place on those real systems.
