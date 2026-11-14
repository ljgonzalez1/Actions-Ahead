# syntax=docker/dockerfile:1
# ─────────────────────────────────────────────────────────────────────────────
#  Action Plan · API (image «action-plan-api»: the «api» and «migrate» services)
#  Build context: the root of the project.
#
#  Stage «builder»        installs the workspace, runs the tests (the image is not
#                       built when one fails) and bundles the API into dist/.
#  Stage «runtime-deps» installs the three packages kept outside the bundle
#                       (sharp, @napi-rs/canvas, pdfjs-dist) at the tested versions.
#  Stage «target»          Node + the bundle + those packages. No source code, no
#                       development tools, no tests. Runs as a normal user.
#
#  The build stages carry the label org.action-plan.stage=build, so they can be
#  removed afterwards:  docker image prune -f --filter label=org.action-plan.stage=build
#  (and «docker builder prune» for the BuildKit cache).
# ─────────────────────────────────────────────────────────────────────────────
ARG NODE_IMAGE=node:26.13.0-alpine3.24

FROM ${NODE_IMAGE} AS sources
LABEL org.action-plan.stage="build"
WORKDIR /src
ENV CI=true
COPY package.json package-lock.json tsconfig.base.json ./
COPY shared/config/package.json shared/config/
COPY shared/i18n/package.json shared/i18n/
COPY shared/core/package.json shared/core/
COPY api/package.json api/
COPY web/package.json web/

# Run the suite on the image's native build platform as well as the browser platform.
FROM manifests AS sources
ENV TZ=UTC
RUN --mount=type=cache,target=/root/.npm npm ci --include=dev --no-audit --no-fund --ignore-scripts
# The test stage needs all project sources; partial subsets hide cross-workspace regressions.
COPY shared shared
COPY api api
COPY web web
COPY backup backup
COPY gateway gateway
COPY storage storage
COPY docs docs
COPY scripts scripts
COPY qa qa
COPY compose.yml example.env template.env README.md ./
# Tests inspect the effective Docker context policy, including in clean image builds.
COPY .dockerignore .dockerignore
COPY .gitignore .gitignore
COPY data/examples data/examples
COPY data/schema data/schema
FROM sources AS test
ARG AP_TEST_MAX_WORKERS=8
ENV AP_TEST_MAX_WORKERS=${AP_TEST_MAX_WORKERS}
# Fail the image build on any type error, native regression, API, web, or coverage failure.
RUN npm run qa:prod:build
RUN touch /tests-passed

FROM sources AS builder
COPY --from=test /tests-passed /tests-passed
RUN sh -n api/docker-entrypoint.sh && npm run build -w api

FROM ${NODE_IMAGE} AS runtime-deps
LABEL org.action-plan.stage="build"
WORKDIR /deps
COPY --from=builder /src/api/dist/package.json ./package.json
COPY --from=builder /src/api/.runtime-lock/package-lock.json ./package-lock.json
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --no-audit --no-fund --ignore-scripts

FROM ${NODE_IMAGE} AS target
RUN apk add --no-cache su-exec tzdata
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3001 \
    DATA_DIR=/app/data
WORKDIR /app
COPY --from=runtime-deps /deps/node_modules ./node_modules
COPY --from=builder /src/api/dist/ ./
COPY --from=builder /src/api/docker-entrypoint.sh /usr/local/bin/entrypoint
RUN chmod 755 /usr/local/bin/entrypoint \
 && mkdir -p /app/data /run/gateway \
 && chown node:node /app/data /run/gateway \
 && chmod 700 /run/gateway
EXPOSE 3001
HEALTHCHECK --interval=15s --timeout=5s --start-period=40s --retries=5 \
  CMD wget -qO- http://127.0.0.1:3001/api/health >/dev/null || exit 1
ENTRYPOINT ["entrypoint"]
CMD ["node", "server.mjs", "serve"]

# Optional, separate PostgreSQL worker. The HTTP API uses the smaller app target.
FROM app AS backup
RUN apk add --no-cache postgresql18-client
HEALTHCHECK NONE
CMD ["node", "server.mjs", "backup:run"]
