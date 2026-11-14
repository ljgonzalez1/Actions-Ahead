# syntax=docker/dockerfile:1
# ─────────────────────────────────────────────────────────────────────────────
#  Action Plan · site (image «action-plan-web»: the «web» service)
#  Build context: the root of the project.
#
#  Stage «builder»  installs the workspace, runs the tests (the image is not built
#                 when one fails), builds the site (Vite) and precompresses it.
#  Stage «target»    Node without dependencies serves the files, checks ALLOWED_HOSTS
#                 and writes the page metadata in the visitor's language, the
#                 manifest of the device's theme, robots.txt, sitemap.xml, ai.txt
#                 and llms.txt. Runs as the «node» user. No source code.
#
#  Remove the build stages afterwards:
#    docker image prune -f --filter label=org.action-plan.stage=build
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
ARG BUILD_ID=""
RUN BUILD_ID="${BUILD_ID}" npm run build -w web

FROM ${NODE_IMAGE} AS target
ENV NODE_ENV=production \
    PORT=3000
WORKDIR /srv
COPY --from=builder --chown=root:root /src/web/dist ./dist
COPY --from=builder --chown=root:root /src/web/serve/server.mjs ./server.mjs
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=5 \
  CMD wget -qO- http://127.0.0.1:3000/healthz >/dev/null || exit 1
CMD ["node", "server.mjs", "dist"]
