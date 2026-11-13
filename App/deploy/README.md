# Action Plan v8 deployment and database recovery

Run the commands from the project root using the same tested image digests for the API, web and gateway. Use [the environment example](../example.env) to configure a dedicated v8 database, bucket and operator credentials. Never use the database or bucket from an older installation as the initialization target.

## Single-host Compose

1. Provision storage and a fresh PostgreSQL database. The default `postgres,s3` Compose profiles use a local PostgreSQL cluster and S3-compatible endpoint. Remove a local profile when you configure its external replacement.
2. Run `docker compose config --quiet`, then `docker compose build` and `docker compose up -d --wait`. Keep the tested image IDs and build logs. `docker compose logs migrate` shows the one-shot initialization result.
3. Check Nginx and the running ports. Run `docker compose exec gateway nginx -t`. Inspect `docker compose exec gateway nginx -T` privately for `worker_connections 768` and `client_max_body_size 134217728`. Its rendered configuration contains the gateway credential. Redact it before sharing output. Check `/proc/<nginx-worker-pid>/limits` inside the container and sample parallel requests to both `/api/health` and `/healthz` through the gateway.
4. Place the TLS edge in front of the gateway. Restrict the gateway listener to trusted edge addresses in the host firewall. Keep the API, web, database and S3 service ports on their respective private networks.

Run the HTTPS and direct shared-route checks with `sh deploy/probe.sh https://plan.example.com https://api.example.com "$SHARE_TOKEN"` using an active test share. For same-origin routing omit the API origin or repeat the site origin when giving a share token.

## Compose across hosts

Use the same [Compose project](../compose.yml) on two workload hosts. Point both at the same externally managed v8 PostgreSQL and S3 endpoints. Run the optional backup worker on one host with its own backup destination. Keep the primary and backup PostgreSQL instances and the S3 service independently available. Keep each host's local Compose volumes and directories separate.

Use matching public origins, allowed hosts, application and gateway secrets and image IDs on both hosts. Store the secrets in a protected `.env` on each host. The local gateway volume is created by `migrate` on each host. An external browser API origin requires HTTPS and a matching CORS configuration. Use scoped bearer tokens for external clients. Set `TRUSTED_PROXIES` to the addresses of the proxies that actually connect to each gateway.

Build and verify the candidate images once. Transfer them through a registry or with `docker image save` and `docker image load`. Tag the approved images with the same `IMAGE_TAG` on each workload host and compare their image IDs with the verification record before starting the stack. Use `COMPOSE_PROFILES=` for the externally managed PostgreSQL and S3 services and configure their connection values in `.env`.

```sh
docker compose config --quiet
docker compose up -d --no-build --pull never --wait
docker compose ps
```

Complete the first database initialization on the first host before adding the second. Confirm `migrate` exited successfully, then check the two hosts independently. On each host Compose can run multiple API and web containers via `API_REPLICAS` and `WEB_REPLICAS`. Set each HAProxy backend server to a different workload host's gateway port.

### Redundant TLS ingress

Run HAProxy and Keepalived on two physical ingress hosts. Render [HAProxy](edge/haproxy.cfg.template), [Keepalived](edge/keepalived.conf.template) and [the TLS health script](edge/health.sh.template) separately on each. Set `GATEWAY_A` and `GATEWAY_B` to two different gateway hosts and ports. `EDGE_ID` is a short unique label such as `edge-a`. Use a certificate valid for the public frontend and API names. Use the same pair of TLS names in the health script. For a private CA, install its root on the edge and probe hosts.

Keepalived assumes a protected Layer 2 network where both ingress hosts can announce one virtual IP. Configure the interface, router ID, peer addresses, VIP and priorities for that network. Restrict VRRP to the intended peers. If the network does not support this topology, use a redundant entry service with equivalent independent targets and TLS checks. Point the public names to the selected ingress only after staging acceptance.

Check the rendered configs with `haproxy -c -f /etc/haproxy/haproxy.cfg` and `keepalived -t -f /etc/keepalived/keepalived.conf`. Both HAProxy instances check frontend `/healthz` and database-backed API `/api/health` at each gateway. The Compose API container's liveness probe uses `/api/livez`. Match the ingress server timeouts of 13 s and 98 s to GATEWAY_PROXY_TIMEOUT and GATEWAY_DOCX_TIMEOUT on each gateway when overriding them. Run the keepalive health script against each TLS ingress before enabling the VIP. Nginx discovers API and web replicas by service DNS. For a planned stop, withdraw the affected edge destination and let existing requests drain. Use the same operation ID and body when recovering a lost acknowledgment.

From a third host, record a baseline over the actual network. Use the real names and `--resolve`-style candidate addresses before changing DNS. Then stop the active ingress host through the staging platform and verify that the other host serves the VIP. Repeat in the opposite direction and separately stop an API workload host while authenticating and reading/writing from a disposable account. Keep the host event timestamps, probe output, replica placement, a final read after the test mutation, and the tested digests.

```sh
sh deploy/failover-probe.sh before plan.example.com api.example.com 192.0.2.20 192.0.2.10 192.0.2.11 "$SHARE_TOKEN"
# Usa el ID de la entrada activa que imprimió la prueba anterior.
PLAN_PREVIOUS_INGRESS_ID=edge-a sh deploy/failover-probe.sh after plan.example.com api.example.com 192.0.2.20 192.0.2.10 192.0.2.11 "$SHARE_TOKEN"
```

The probe checks TLS names, frontend and API readiness, ingress identity and, when provided, a live share route. Its reported time starts at invocation. Record the elapsed time from the actual host failure separately. CI exercises multiple API processes in one disposable container. Confirm host-level failover on the staged multi-host topology before moving public traffic.

## Independent PostgreSQL backup

Activate `backup,backup-postgres` in Compose for the local test pair, or `backup` with `BACKUP_HOST` set for an external cluster. The two databases must have different PostgreSQL system identifiers. Initialize the dedicated backup database empty. Set `BACKUP_CONFIRM_TARGET` to the exact `host:port/database` that will be cloned. The PostgreSQL roles need access to `pg_control_system()` for identity checks. The source worker uses the app database role and owns its journal schema and triggers. The backup role needs privileges to recreate the app schema in the dedicated copy and to create and drop an isolated staging database for recovery. Run the worker on a private network and use TLS with certificate verification for remote PostgreSQL. For private CAs mount `DB_SSL_CA_FILE` in the backup container for the libpq commands and Node connections. Configure the S3 endpoint and credentials on the worker for recovery validation.

The worker starts from a consistent PostgreSQL snapshot paired with its journal checkpoint. Row events follow the source transaction. A deferred trigger serializes the assignment of a public sequence while holding a transaction lock until commit. A rolled-back transaction leaves a gap at most. The worker applies the ordered events and updates the destination checkpoint in one transaction. A retry reads the destination checkpoint before selecting further events. Source journal cleanup waits for the verified destination. A new source commit resets `BACKUP_IDLE_S`, which defaults to five seconds with a one-second polling interval. Monitor pending batches during sustained traffic, which can postpone copying until the next quiet interval.

Open **Database backup** in administration for the current checkpoint, last verified copy, pending count and blocked reason. Disabling backup pauses capture, applying, restore and notices. Enabling it again or choosing to reclone requires confirmation of the target and generation, then applies a new source snapshot. The worker sends one administrator notice per six-hour interval from the start of a failure while the current SMTP settings are enabled and verified. SMTP is attempted once per interval to avoid duplicate submissions after an ambiguous response.

The backup stores PostgreSQL rows. Keep the S3 bucket accessible with its own durability controls. Object deletion checks live attachment and avatar references, pending journal events, the last verified copy and retained restore points. Keep external lifecycle policies from deleting referenced keys. The PostgreSQL backup does not replace S3 replication or object versioning.

## Supervised database restore

The operator commands run in the `backup` image. Prepare uses the latest verified backup checkpoint. Review the reported UTC time, checkpoint and number of later primary commits that will be lost. It sets durable maintenance and blocks new writes on every API instance and journal participant. The backup worker pauses on the same flag. Take a maintenance window, withdraw the API from the public entry and drain and stop every API replica before applying. The command checks for remaining API connections. Stop other custom database writers as well.

```sh
docker compose --profile backup run --rm --no-deps backup node server.mjs backup:restore prepare
# Revisa el punto y el impacto. Usa la confirmación que imprimió prepare.
docker compose stop api backup
restore_id='<confirmation>'
return_dir='/secure/action-plan-return-points'
docker compose --profile backup run --rm --no-deps -v "$return_dir:/returns" backup \
  node server.mjs backup:restore apply "$restore_id" /returns
docker compose --profile backup run --rm --no-deps backup node server.mjs backup:restore status
```

The return directory must already exist and be writable by the worker user inside the container. Use a persistent encrypted filesystem with restricted access and space for the database dump. `apply` restores the verified checkpoint into a separate candidate database. It validates source and target identities, migration version, columns, constraints, indexes, sequence positions, plan identities and S3 references. The original primary is saved even if its data or S3 references are damaged. Its dump and SHA-256 manifest are written before applying changes. Primary replacement, a new sync epoch and change head, and the maintenance-state marker commit together. Old sessions, tokens, recovery links and operation receipts are invalidated. Share revocations and expiry restrictions in the former primary still apply to matching restored shares. Previously queued mail requires separate review.

Review the successful `applied` result and the return-point manifest, then run the explicit resume command and restart the API and backup worker. The command verifies the restored primary again before releasing maintenance. Sign in using a test account, check the intended plan revision and open a referenced attachment and share route before restoring public traffic. Observe the backup worker's new generation before reporting readiness. Old offline operations go to review because their previous epoch is invalid.

```sh
docker compose --profile backup run --rm --no-deps backup node server.mjs backup:restore resume "$restore_id"
docker compose up -d api backup
```

If preparation or validation failed before application, use `status` to check the phase. `cancel <confirmation>` releases an uncommitted preparation. If `apply` was interrupted, check `status` before deciding whether to retry or cancel. A committed restore stays in maintenance until `resume`. Keep the pre-restore dump as the rollback point. If the applied state cannot be accepted, verify that dump's SHA-256 and restore it into a separate PostgreSQL database with the matching image's migrations and S3 configuration. Test that candidate under an isolated endpoint before selecting it for a controlled recovery. Preserve a fresh sync epoch when moving traffic to a candidate. Record the resulting primary identity and verify backup configuration before restarting the worker. Once the return point is intentionally retired, `release <confirmation>` unpins its S3 keys. Dispose of the archived dump through the operator's retention process.

## Verification

The [Docker suite](../qa/run-docker.sh) includes [the backup integration](../qa/check-backup.sh) with separate PostgreSQL clusters and a disposable S3 service. It covers commit order, rollback, idle reset, an incompatible target, restart, confirmation, a failed S3 validation, atomic replacement, fresh epoch and generation reclone. The review for the actual deployment requires these results and the independent ingress and host-failure observations above. PostgreSQL snapshot and transaction behavior are described in the upstream references. [PostgreSQL pg_dump](https://www.postgresql.org/docs/18/app-pgdump.html) · [PostgreSQL TRUNCATE](https://www.postgresql.org/docs/18/sql-truncate.html)

## Target handoff

| Setting | Target |
| --- | --- |
| Proxmox container | CTID 15171 with a clean Linux image |
| Disk and memory | 30 GB and 2 GB |
| CPU | Two full cores, `cores=2` and `cpulimit=2` |
| Address | `10.0.15.171/19` with gateway `10.0.0.1` |
| Public names | `https://plan.ljg.cl` and `https://plan.ljg.cl/shr/{token}` |

1. Confirm CTID, address and bridge availability with the destination operator. Verify the route, DNS and free disk in the container and ingress access from the edge. Record `pct config 15171` after applying the resources and network settings.
2. Approve the candidate in an isolated stack and record the ZIP checksum and the image digests. Transfer the ZIP to the confirmed staging directory with `pct push` or the operator’s equivalent. Compare `sha256sum` and size at both ends before extraction. The two-gigabyte container can pull images built and verified on a larger test host.
3. Apply the isolated v8 migrations and check the PostgreSQL and S3 destinations. Start the approved image digests. Exercise authentication, a write, an attachment, `/shr/`, and the required host-failure cases. Before switching traffic, probe the candidate through the intended TLS names and SNI from a separate host.
4. Retain the previous ingress configuration, certificate and service as the traffic return point. After the candidate passes HTTPS and share checks, enable `onboot` on 15171 and verify the identity of the previous CTID before changing its startup setting.
5. After the new share route passes direct navigation and reload from outside, retire the `shr.plan.ljg.cl` DNS record and old virtual host. Confirm the certificate that covers `plan.ljg.cl` before removing a certificate used by the old host. Record the final DNS, TLS, health and share results.
