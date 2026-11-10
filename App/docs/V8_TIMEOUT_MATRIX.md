# v8 connection, request, storage and document timeout budgets

All values below are **defaults**, not absolute operation duration limits; explicit configuration should win wherever a setting is exposed. The prior-reference request timeouts are 10 s for the gateway proxy idle interval, 20 s for ordinary browser requests and 30 s for S3 operations. The approximately 30% larger v8 equivalents are **13 s**, **26 s** and **39 s**. Timeouts that guard different layers should not be conflated.

| Operation/layer | Effective default | Meaning / configuration |
|---|---|---|
| Client standard fetch | 26,000 ms | Whole ordinary operation timeout; browser `web/src/app/api.ts` |
| Client DOCX request | 65,000 ms | Single document generation; 2.5 × 26 s, 3.25 × original 20 s |
| DOCX API generation | 65,000 ms | Dedicated generation deadline in API document service |
| Nginx normal proxied request | 13 s | Inactivity **between reads/writes**; `GATEWAY_PROXY_TIMEOUT` |
| Nginx DOCX proxied request | 98 s | Idle allowance for one Word download, `GATEWAY_DOCX_TIMEOUT` |
| Nginx upstream connection | 6,500 ms | `proxy_connect_timeout` |
| Nginx client-body inactivity | 39 s | `client_body_timeout`; not overall upload time |
| Nginx client-header inactivity | 19,500 ms | `client_header_timeout` |
| API Fastify request timeout | 390,000 ms | Time waiting for request data; separate from domain operation deadlines |
| S3 request | 39 s | `S3_TIMEOUT_S`, each underlying storage request, excluding retries |
| API operation early receipt | 10,400 ms | `OPS_EARLY_REPLY_MS`; API returns 202 if still running |
| Client minor / major ack | 2,600 / 39,000 ms | `ACK_MINOR_MS`, `ACK_MAJOR_MS` (operation type dependent) |
| Client operation polling | 1,300 ms intervals, 13,000 ms window | `OPS_POLL_MS`, `OPS_POLL_WINDOW_MS` |
| Graceful API shutdown | 110,000 ms | `SHUTDOWN_GRACE_MS`, below Swarm 120 s stop-grace period |
| Web graceful shutdown | 28 s force limit | Below Swarm 30 s stop-grace period |
| External ingress idle limit | At least 110 s recommended | Depends on operator's host-level VIP, LB or reverse proxy; not enforceable by Swarm |

The outer proxy allowance must cover any unresponsive-but-valid inner operation or permit an early 202 idempotent receipt. The Word-specific route is deliberately larger than 65 s to permit streaming/serialization overhead. An external reverse proxy must not close the DOCX request earlier, and any hard total deadline must be sized separately from an Nginx inactivity timeout. A 26 s ordinary browser timeout does not guarantee an operation finished: consult the operation receipt by `X-Op-Id` before retrying.

**Verification requiring running infrastructure:** `nginx -t`, `nginx -T`, effective `worker_connections 768` and file descriptors, an 11 s idle response succeeding under the new 13 s threshold, a >13 s idle response failing gracefully, a DOCX near 65 s, an S3 request approaching 39 s, a 128 MiB gateway body limit and the external ingress's effective end-to-end budget. The current static checks do not establish those outcomes.
