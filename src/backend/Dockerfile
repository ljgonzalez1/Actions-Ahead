# syntax=docker/dockerfile:1
# ─────────────────────────────────────────────────────────────────────────────
#  Action Plan · API (image «action-plan-backend»: the «backend», «migrate» and «backup» services)
#  Build context: the root of the repository (compose.yml passes it; the allow-list .dockerignore
#  keeps .env, the s3/ folder and everything that is not code, examples or schema out).
#
#  Base images (.env; empty = the recommended default):
#    BACKEND_NODE_BUILD_IMAGE    the Node.js image of the stages that install, lint, test and build
#                                (default node:26.13.1-alpine3.24)
#    BACKEND_NODE_RUNTIME_IMAGE  the Node.js image of the final image (default: the build image)
#  Any variant of the official image works (alpine, slim, bookworm, trixie…), also from a mirror
#  (mirror.gcr.io/library/node:26.13.1-alpine3.24): src/docker/ensure-packages.sh installs what each
#  stage lacks with the package manager of that image.
#
#  The checks run BEFORE the product is built, and any failure produces no image:
#   «deps»          npm ci from the lockfile (no install scripts: native code comes prebuilt)
#   «test»          lint (oxlint), typecheck, and the unit and integration tests of config, core,
#                   i18n and backend (the API over HTTP on PGlite, an in-process PostgreSQL). No
#                   coverage and nothing that needs Docker: those run with npm run qa / qa:docker.
#   «build»         copies the marker of «test» (so BuildKit always runs «test»), then bundles the
#                   API into dist/ in a separate step
#   «runtime-deps»  sharp, @napi-rs/canvas and pdfjs-dist at the tested versions, for the C library
#                   of the runtime image (musl on Alpine, glibc elsewhere)
#   «backend»       Node + the bundle + those packages. No source code, no development tools, no
#                   tests. Runs as a normal user. This is the default (last) target.
#
#  Cache: BuildKit reuses a stage whose inputs did not change (same sources, same lockfile). To force
#  a fresh run of the checks: --build-arg TEST_RUN_ID="$(date +%s)" (or --no-cache). The build stages
#  carry the label org.action-plan.stage=build:
#    docker image prune -f --filter label=org.action-plan.stage=build ; docker builder prune -f
# ─────────────────────────────────────────────────────────────────────────────
ARG BACKEND_NODE_BUILD_IMAGE=
ARG BACKEND_NODE_RUNTIME_IMAGE=
ARG NODE_BUILD_IMAGE=${BACKEND_NODE_BUILD_IMAGE:-node:26.13.1-alpine3.24}
ARG NODE_RUNTIME_IMAGE=${BACKEND_NODE_RUNTIME_IMAGE:-${NODE_BUILD_IMAGE}}

FROM ${NODE_BUILD_IMAGE} AS deps
LABEL org.action-plan.stage="build"
WORKDIR /repo/src
ENV CI=true TZ=UTC
RUN --mount=type=bind,source=src/docker/ensure-packages.sh,target=/tmp/ensure-packages.sh \
    --mount=type=secret,id=build_ca \
    BUILD_CA=/run/secrets/build_ca sh /tmp/ensure-packages.sh tzdata ca-certificates
COPY src/package.json src/package-lock.json src/tsconfig.base.json src/.oxlintrc.json ./
COPY src/shared/config/package.json shared/config/
COPY src/shared/i18n/package.json shared/i18n/
COPY src/shared/core/package.json shared/core/
COPY src/backend/package.json backend/
COPY src/app/package.json app/
# BUILD_CA_FILE (.env): the certificate authority of a proxy that inspects TLS, for the downloads of npm
RUN --mount=type=cache,target=/root/.npm --mount=type=secret,id=build_ca \
    if [ -s /run/secrets/build_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/build_ca; fi; \
    npm ci --no-audit --no-fund --ignore-scripts

FROM deps AS test
LABEL org.action-plan.stage="build"
COPY src/shared shared
COPY src/backend backend
COPY src/scripts scripts
# The deployment files the tests cross-check with shared/config (timeouts, health checks, variables)
COPY src/gateway gateway
COPY src/s3 s3
COPY src/docker docker
COPY src/app app
COPY example.env compose.yml stack.yml /repo/
# The plan format: examples, JSON Schema and manual (read by the tests of core and of the documents)
COPY examples /repo/examples
COPY schema /repo/schema
COPY docs/format.md /repo/docs/format.md
# Changing it forces a fresh run of every step below (docs/operation.md, «Cache of the tests»)
ARG TEST_RUN_ID=""
RUN echo "checks of run ${TEST_RUN_ID:-cached}" \
 && npx oxlint -c .oxlintrc.json --deny-warnings shared backend scripts
RUN npx tsc -p shared/config --noEmit && npx tsc -p shared/i18n --noEmit && npx tsc -p shared/core --noEmit && npx tsc -p backend --noEmit
# Two test workers at most (each backend file starts its own in-process PostgreSQL): fits 4 GB
RUN npm test -w shared/config && npm test -w shared/core && npm test -w shared/i18n && npm test -w backend
RUN mkdir -p /qa && printf 'backend checks passed (run %s)\n' "${TEST_RUN_ID:-cached}" > /qa/tests-passed

FROM deps AS build
LABEL org.action-plan.stage="build"
# The build depends on the checks of this same revision: without this marker there is no image
COPY --from=test /qa/tests-passed /qa/tests-passed
COPY src/shared shared
COPY src/backend backend
RUN npm run build -w backend

FROM ${NODE_RUNTIME_IMAGE} AS runtime-deps
LABEL org.action-plan.stage="build"
WORKDIR /deps
COPY --from=build /repo/src/backend/dist/package.json ./
RUN --mount=type=cache,target=/root/.npm --mount=type=secret,id=build_ca \
    if [ -s /run/secrets/build_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/build_ca; fi; \
    npm install --omit=dev --no-audit --no-fund --ignore-scripts --no-package-lock

FROM ${NODE_RUNTIME_IMAGE} AS backend
RUN --mount=type=bind,source=src/docker/ensure-packages.sh,target=/tmp/ensure-packages.sh \
    --mount=type=secret,id=build_ca \
    BUILD_CA=/run/secrets/build_ca sh /tmp/ensure-packages.sh su-exec tzdata ca-certificates
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3001 \
    DATA_DIR=/app/data
WORKDIR /app
COPY --from=runtime-deps /deps/node_modules ./node_modules
COPY --from=build /repo/src/backend/dist/ ./
COPY --from=build /qa/tests-passed /usr/share/action-plan/backend-tests-passed
COPY src/backend/docker-entrypoint.sh /usr/local/bin/entrypoint
COPY src/docker/run-as.sh /usr/local/bin/run-as
COPY src/docker/healthcheck.mjs /usr/local/lib/action-plan/healthcheck.mjs
RUN chmod 755 /usr/local/bin/entrypoint /usr/local/bin/run-as \
 && mkdir -p /app/data /run/gateway /run/plan-secrets \
 && chown node:node /app/data /run/gateway /run/plan-secrets \
 && chmod 700 /run/gateway /run/plan-secrets
EXPOSE 3001
HEALTHCHECK --interval=15s --timeout=6.5s --start-period=40s --retries=5 \
  CMD ["node", "/usr/local/lib/action-plan/healthcheck.mjs", "http://127.0.0.1:3001/api/health"]
ENTRYPOINT ["entrypoint"]
CMD ["node", "server.mjs", "serve"]
