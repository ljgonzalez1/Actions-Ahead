# syntax=docker/dockerfile:1
# ─────────────────────────────────────────────────────────────────────────────
#  Action Plan · API (image «action-plan-api»: the «api» and «migrate» services)
#  Build context: the root of the project.
#
#  Stage «test»         checks every workspace and runs PostgreSQL, S3 and browser tests.
#  Stage «build»        bundles the API after the test stage succeeds.
#  Stage «runtime-deps» installs the three packages kept outside the bundle
#                       (sharp, @napi-rs/canvas, pdfjs-dist) at the tested versions.
#  Stage «app»          Node + the bundle + those packages. No source code, no
#                       development tools, no tests. Runs as a normal user.
#
#  The build stages carry the label org.action-plan.stage=build, so they can be
#  removed afterwards:  docker image prune -f --filter label=org.action-plan.stage=build
#  (and «docker builder prune» for the BuildKit cache).
# ─────────────────────────────────────────────────────────────────────────────
ARG NODE_IMAGE=node:26.13.0-alpine3.24

ARG QA_NODE_IMAGE=node:26.13.0-trixie-slim
ARG QA_POSTGRES_IMAGE=postgres:18.6-trixie
ARG QA_S3_IMAGE=versity/versitygw:v1.10.0

FROM ${NODE_IMAGE} AS manifests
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
COPY shared shared
COPY api api
COPY web web
COPY data/examples data/examples
COPY data/schema data/schema
COPY qa/edge-timeouts.test.mjs qa/edge-timeouts.test.mjs
COPY deploy/edge/haproxy.cfg.template deploy/edge/haproxy.cfg.template
COPY gateway/default.conf.template gateway/default.conf.template

FROM sources AS unit-test
RUN npm run typecheck
RUN npm test
RUN mkdir /qa && touch /qa/unit-tests-passed

FROM ${QA_NODE_IMAGE} AS qa-node
FROM ${QA_S3_IMAGE} AS qa-s3
RUN mkdir /qa-bin && cp "$(command -v versitygw)" /qa-bin/versitygw

FROM ${QA_POSTGRES_IMAGE} AS test
WORKDIR /src
ENV CI=true TZ=UTC ACTION_PLAN_TEST_CONTAINER=1 \
    PLAYWRIGHT_BROWSERS_PATH=/opt/playwright-browsers \
    NODE_PATH=/opt/playwright/node_modules
COPY --from=qa-node /usr/local/bin/node /usr/local/bin/node
COPY --from=qa-node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
COPY --from=qa-s3 /qa-bin/versitygw /usr/local/bin/versitygw
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx
# Playwright and its exact playwright-core dependency install outside the app workspaces.
RUN --mount=type=cache,target=/root/.npm npm install --prefix /opt/playwright --no-save --omit=optional --no-audit --no-fund --ignore-scripts playwright@1.62.1 \
 && /opt/playwright/node_modules/.bin/playwright install --with-deps chromium firefox webkit \
 && rm -rf /var/lib/apt/lists/*
COPY --from=manifests /src/ ./
RUN --mount=type=cache,target=/root/.npm npm ci --include=dev --no-audit --no-fund --ignore-scripts
COPY --from=unit-test /qa/unit-tests-passed /qa/unit-tests-passed
COPY shared shared
COPY api api
COPY web web
COPY data/examples data/examples
COPY data/schema data/schema
COPY qa qa
ARG QA_EXHAUSTIVE_SCALE=0
RUN QA_EXHAUSTIVE_SCALE="$QA_EXHAUSTIVE_SCALE" npm run test:docker
RUN touch /qa/tests-passed

FROM scratch AS test-reports
COPY --from=test /src/api/coverage /coverage/api
COPY --from=test /src/web/coverage /coverage/web
COPY --from=test /src/shared/config/coverage /coverage/config
COPY --from=test /src/shared/core/coverage /coverage/core
COPY --from=test /src/shared/i18n/coverage /coverage/i18n
COPY --from=test /src/qa-results /results

FROM sources AS build
COPY --from=test /qa/tests-passed /qa/tests-passed
RUN npm run build -w api

FROM ${NODE_IMAGE} AS runtime-deps
LABEL org.action-plan.stage="build"
WORKDIR /deps
COPY --from=build /src/api/dist/package.json ./
RUN --mount=type=cache,target=/root/.npm npm install --omit=dev --no-audit --no-fund --ignore-scripts --no-package-lock

FROM ${NODE_IMAGE} AS app
RUN apk add --no-cache su-exec tzdata
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3001 \
    DATA_DIR=/app/data
WORKDIR /app
COPY --from=runtime-deps /deps/node_modules ./node_modules
COPY --from=build /src/api/dist/ ./
COPY api/docker-entrypoint.sh /usr/local/bin/entrypoint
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
