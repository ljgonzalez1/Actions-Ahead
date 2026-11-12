# syntax=docker/dockerfile:1
# ─────────────────────────────────────────────────────────────────────────────
#  Action Plan v0.8.1 · API (image «action-plan-backend»: the «backend» and «migrate» services)
#  Build context: src/ (the root of the npm workspace).
#
#  The automated suite runs BEFORE the product is built, in its own stage, and a failing test
#  prevents the image (AP2_TEST_CI, section 10 of the spec):
#   «deps»          installs the workspace from the lockfile (npm ci, no install scripts).
#   «test»          typecheck, unit and integration tests with coverage (core, i18n, backend over
#                   PGlite) and npm run test:docker: the API against a REAL PostgreSQL 18 (main and
#                   backup) and the REAL S3-compatible storage (versitygw), both started inside
#                   this stage and stopped afterwards. Its last step writes /qa/tests-passed.
#   «reports»       only the coverage summaries and the marker (--target reports --output …).
#   «build»         copies /qa/tests-passed from «test» (so BuildKit always runs «test») and,
#                   in a separate RUN, bundles the API into dist/.
#   «runtime-deps»  installs the three packages kept outside the bundle (sharp,
#                   @napi-rs/canvas, pdfjs-dist) at the tested versions.
#   «backend»       Node + the bundle + those packages. No source code, no development tools,
#                   no tests. Runs as a normal user. This is the default (last) target.
#
#  Cache: BuildKit reuses a stage whose inputs did not change (same sources, same lockfile: the
#  same revision already passed). To force a fresh run of the tests:
#    docker compose build --build-arg TEST_RUN_ID="$(date +%s)" backend
#  (or --no-cache). The build stages carry the label org.action-plan.stage=build:
#    docker image prune -f --filter label=org.action-plan.stage=build ; docker builder prune -f
# ─────────────────────────────────────────────────────────────────────────────
ARG NODE_IMAGE=node:26.13.0-alpine3.24
ARG VERSITYGW_IMAGE=versity/versitygw:v1.10.0

FROM ${VERSITYGW_IMAGE} AS versitygw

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
# Install scripts are not run (no package needs them: native code comes prebuilt)
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund --ignore-scripts

FROM deps AS test
LABEL org.action-plan.stage="build"
# Throw-away services of test:docker: PostgreSQL 18 (as the «db» service) and versitygw (as «s3»)
RUN apk add --no-cache su-exec 'postgresql18~18.6' 'postgresql18-client~18.6' 'postgresql18-contrib~18.6'
COPY --from=versitygw /usr/local/bin/versitygw /usr/local/bin/versitygw
COPY shared shared
COPY backend backend
COPY data/examples data/examples
COPY data/schema data/schema
COPY data/README.md data/README.md
# The deployment files the tests cross-check with shared/config (timeouts of the gateway, health checks)
COPY gateway gateway
COPY s3/Dockerfile s3/Dockerfile
COPY app/Dockerfile app/Dockerfile
# Changing it forces a fresh run of every step below (docs/operation.md, «Cache of the tests»)
ARG TEST_RUN_ID=""
RUN echo "test run ${TEST_RUN_ID:-cached}" \
 && npx tsc -p shared/config --noEmit && npx tsc -p shared/i18n --noEmit && npx tsc -p shared/core --noEmit && npx tsc -p backend --noEmit
# Unit and integration tests with coverage of lines, functions and branches (AP2_QA_COBERTURA)
# Test workers in parallel (each backend file starts its own in-process PostgreSQL: memory grows
# with them). 2 fits a 2 GB build machine; raise it on a larger one: --build-arg TEST_MAX_WORKERS=6
ARG TEST_MAX_WORKERS=2
RUN npm run coverage -w shared/core -- --maxWorkers=${TEST_MAX_WORKERS} && npm run coverage -w shared/i18n -- --maxWorkers=${TEST_MAX_WORKERS} && npm run coverage -w backend -- --maxWorkers=${TEST_MAX_WORKERS}
RUN npm run test:docker -w backend
RUN mkdir -p /qa/coverage \
 && for w in shared/core shared/i18n backend; do cp "$w/coverage/coverage-summary.json" "/qa/coverage/$(echo "$w" | tr / -).json"; done \
 && printf 'backend tests passed (run %s)\n' "${TEST_RUN_ID:-cached}" > /qa/tests-passed

# The reports of the tests, for CI: docker build -f backend/Dockerfile --target reports --output type=local,dest=qa-backend .
FROM scratch AS reports
COPY --from=test /qa /

FROM deps AS build
LABEL org.action-plan.stage="build"
# The build depends on the tests of this same revision: without this marker there is no image
COPY --from=test /qa/tests-passed /qa/tests-passed
COPY shared shared
COPY backend backend
RUN npm run build -w backend

FROM ${NODE_IMAGE} AS runtime-deps
LABEL org.action-plan.stage="build"
WORKDIR /deps
COPY --from=build /src/backend/dist/package.json ./
RUN --mount=type=cache,target=/root/.npm npm install --omit=dev --no-audit --no-fund --ignore-scripts --no-package-lock

FROM ${NODE_IMAGE} AS backend
RUN apk add --no-cache su-exec tzdata
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3001 \
    DATA_DIR=/app/data
WORKDIR /app
COPY --from=runtime-deps /deps/node_modules ./node_modules
COPY --from=build /src/backend/dist/ ./
COPY --from=build /qa/tests-passed /usr/share/action-plan/backend-tests-passed
COPY backend/docker-entrypoint.sh /usr/local/bin/entrypoint
RUN chmod 755 /usr/local/bin/entrypoint \
 && mkdir -p /app/data /run/gateway /run/plan-secrets \
 && chown node:node /app/data /run/gateway /run/plan-secrets \
 && chmod 700 /run/gateway /run/plan-secrets
EXPOSE 3001
HEALTHCHECK --interval=15s --timeout=6.5s --start-period=40s --retries=5 \
  CMD wget -qO- http://127.0.0.1:3001/api/health >/dev/null || exit 1
ENTRYPOINT ["entrypoint"]
CMD ["node", "server.mjs", "serve"]
