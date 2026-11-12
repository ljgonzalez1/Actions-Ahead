# syntax=docker/dockerfile:1
# ─────────────────────────────────────────────────────────────────────────────
#  Action Plan v0.8.1 · site (image «action-plan-app»: the «app» service)
#  Build context: src/ (the root of the npm workspace).
#
#  The automated suite runs BEFORE the product is built, in its own stage, and a failing test
#  prevents the image (AP2_TEST_CI, section 10 of the spec):
#   «deps»   installs the workspace from the lockfile (npm ci, no install scripts).
#   «test»   typecheck and tests of core, i18n and app, with coverage; its last step writes
#            /qa/tests-passed («reports»: only the coverage summaries and the marker).
#   «build»  copies /qa/tests-passed from «test» (so BuildKit always runs «test») and, in a
#            separate RUN, builds the site (Vite) and precompresses it.
#   «app»    Node without dependencies serves the files, checks ALLOWED_HOSTS and writes the
#            page metadata in the visitor's language, the manifest of the device's theme,
#            robots.txt, sitemap.xml, ai.txt and llms.txt, and the public address of the API
#            (PUBLIC_API_URL, read at run time). Runs as the «node» user. No source code.
#  The browser tests (Playwright: Chromium, Firefox, WebKit) run in their own image,
#  src/app/e2e/Dockerfile, against this image (npm run test:e2e, docs/testing.md).
#
#  Cache: to force a fresh run of the tests, --build-arg TEST_RUN_ID="$(date +%s)" (or --no-cache).
#  Remove the build stages afterwards:
#    docker image prune -f --filter label=org.action-plan.stage=build ; docker builder prune -f
# ─────────────────────────────────────────────────────────────────────────────
ARG NODE_IMAGE=node:26.13.0-alpine3.24

FROM ${NODE_IMAGE} AS deps
LABEL org.action-plan.stage="build"
WORKDIR /src
ENV CI=true TZ=UTC
COPY package.json package-lock.json tsconfig.base.json ./
COPY shared/config/package.json shared/config/
COPY shared/i18n/package.json shared/i18n/
COPY shared/core/package.json shared/core/
COPY backend/package.json backend/
COPY app/package.json app/
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund --ignore-scripts

FROM deps AS test
LABEL org.action-plan.stage="build"
COPY shared shared
COPY app app
COPY data/examples data/examples
COPY data/schema data/schema
COPY data/README.md data/README.md
ARG TEST_RUN_ID=""
RUN echo "test run ${TEST_RUN_ID:-cached}" \
 && npx tsc -p shared/config --noEmit && npx tsc -p shared/i18n --noEmit && npx tsc -p shared/core --noEmit && npx tsc -p app --noEmit
# Unit tests with coverage of lines, functions and branches (AP2_QA_COBERTURA)
# Test workers in parallel (each backend file starts its own in-process PostgreSQL: memory grows
# with them). 2 fits a 2 GB build machine; raise it on a larger one: --build-arg TEST_MAX_WORKERS=6
ARG TEST_MAX_WORKERS=2
RUN npm run coverage -w shared/core -- --maxWorkers=${TEST_MAX_WORKERS} && npm run coverage -w shared/i18n -- --maxWorkers=${TEST_MAX_WORKERS} && npm run coverage -w app -- --maxWorkers=${TEST_MAX_WORKERS}
RUN mkdir -p /qa/coverage \
 && for w in shared/core shared/i18n app; do cp "$w/coverage/coverage-summary.json" "/qa/coverage/$(echo "$w" | tr / -).json"; done \
 && printf 'app tests passed (run %s)\n' "${TEST_RUN_ID:-cached}" > /qa/tests-passed

# The reports of the tests, for CI: docker build -f app/Dockerfile --target reports --output type=local,dest=qa-app .
FROM scratch AS reports
COPY --from=test /qa /

FROM deps AS build
LABEL org.action-plan.stage="build"
# The build depends on the tests of this same revision: without this marker there is no image
COPY --from=test /qa/tests-passed /qa/tests-passed
COPY shared shared
COPY app app
ARG BUILD_ID=""
RUN BUILD_ID="${BUILD_ID}" npm run build -w app

FROM ${NODE_IMAGE} AS app
ENV NODE_ENV=production \
    PORT=3000
WORKDIR /srv
COPY --from=build --chown=root:root /src/app/dist ./dist
COPY --from=build /qa/tests-passed /usr/share/action-plan/app-tests-passed
COPY --chown=root:root app/serve/server.mjs ./server.mjs
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=6.5s --start-period=10s --retries=5 \
  CMD wget -qO- http://127.0.0.1:3000/healthz >/dev/null || exit 1
CMD ["node", "server.mjs", "dist"]
