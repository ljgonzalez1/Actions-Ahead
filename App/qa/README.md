# Action Plan v8 verification commands

Use the candidate's project directory and BuildKit on an isolated machine. The local stack in the workflow starts with empty PostgreSQL and S3 storage and uses disposable fixture credentials.

```sh
npm run check:docs
node --test qa/edge-timeouts.test.mjs
docker build --target app -t action-plan-api:qa -f api/Dockerfile .
docker build --target app -t action-plan-web:qa -f web/Dockerfile .
docker build -t action-plan-gateway:qa -f gateway/Dockerfile .
node qa/check-edge.mjs action-plan-gateway:qa
docker build --target test-reports --output type=local,dest=qa-results/build -f api/Dockerfile .
docker build --target test -t action-plan-test:qa -f api/Dockerfile .
sh qa/repeat.sh action-plan-test:qa qa-results/repeated
sh qa/prove-gate.sh qa-results/rejected-builds
```

Each production build requires the marker from `test`. The stage that creates it requires the successful native Alpine `typecheck` and `test` stages for all five test workspaces. A separate Debian stage runs `npm run test:docker` with the same workspace lockfile. It records Vitest branch, line and function coverage and exports branch locations in `coverage-final.json`. It starts PostgreSQL 18.6 and Versity S3 1.10.0 on loopback, applies migrations, and builds disposable API and web binaries for the HTTP and browser suites. After stopping both API replicas, it exercises the commit journal, checkpoint recovery and a verified restore with a second disposable PostgreSQL cluster. The delivery compile runs in a separate stage after these checks. The API `backup` target inherits this gate.

With local dependencies installed, `npm run test:backup` checks the catalogue and SQL guard using fixtures. The two-cluster test also checks omitted preview rows and restores over a primary with a missing newer S3 object. `qa/check-edge.mjs` requires HAProxy, OpenSSL, Docker and a free loopback port 8080 on the Linux test host. It uses the built Nginx gateway and temporary TLS, with a simulated API that delays an SMTP verification response and an S3 download by 20 seconds. It also checks the ordinary timeout.

The browser tool is pinned to Playwright 1.62.1 and uses its pinned Chromium, Firefox and WebKit revisions on Linux. The Chromium cases include a narrow touch-enabled profile, a service worker cold reopen, a cookie expiry during an IndexedDB replay episode, and review after the server-reported six-hour window has expired. The expired-window case controls the timestamp in the authenticated plan response. The system's install prompt, launcher icon, closed-app notifications and physical device behaviour are separate platform cases. The [verification record](../V8_VERIFICATION.md) separates observed results from platform work.

The full build cache is reusable only when the inputs for the stage match. Use `docker build --no-cache ...` when collecting fresh evidence. `qa/repeat.sh` re-executes the suite once after the Dockerfile run and in two independent containers concurrently. Each run starts its own loopback PostgreSQL and S3 services. `qa/prove-gate.sh` checks both delivery targets in a temporary copy of the current build inputs with a deliberately failing test. It requires the intended Vitest failure and checks that neither image tag was produced.

| Evidence | Case |
| --- | --- |
| `build/coverage/` | Coverage reports for the five workspaces |
| `build/results/scale.json` | 1,000 and 5,001-node cases with matched density, 5,001 with heavier text, 16,384/16,385 declarations, an exact configured expansion cap and rejection at 1,048,577 expanded nodes |
| `build/results/browsers.json` | Browser versions and profile results |
| `build/results/landing/` | Screenshots from an isolated demonstration plan. The production web build bundles them into the landing page. |
| `repeated/` | Sequential and independent parallel run logs, browser failure screenshots and traces |
| `rejected-builds/` | Separate API and web build failure evidence |
| `nginx.txt` and `nginx-limits.txt` | Effective proxy configuration and process descriptor limits from the running final images |
| `images.json` | Image IDs used in the running smoke stack |
| `final-browser/` | Chromium cold reopen smoke check against the running images |

Run the exhaustive 1,048,576-node acceptance case on a high-memory test host with `docker build --build-arg QA_EXHAUSTIVE_SCALE=1 --target test-reports --output type=local,dest=qa-results/exhaustive -f api/Dockerfile .`. This allocates the actual compiled graph. It is also available on demand in the workflow.

The [GitHub Actions workflow](../.github/workflows/v8.yml) runs the stack on fresh services, checks authenticated upload and download, concurrent API receipts, DOCX, `/shr/`, the 64 MiB YAML and 128 MiB gateway limits, and a Chromium offline smoke case using the final images. It publishes the reports and logs for the revision tested.
