# syntax=docker/dockerfile:1
# ─────────────────────────────────────────────────────────────────────────────
#  Action Plan · site (image «action-plan-web»: the «web» service)
#  Build context: the root of the project.
#
#  Stage «build»  installs the workspace, runs the tests (the image is not built
#                 when one fails), builds the site (Vite) and precompresses it.
#  Stage «app»    Node without dependencies serves the files, checks ALLOWED_HOSTS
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
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund --ignore-scripts
COPY shared shared
COPY web web
COPY data/examples data/examples
COPY data/schema data/schema
COPY swarm/test swarm/test
COPY swarm/config.mjs swarm/config.mjs
FROM sources AS test
RUN node --test swarm/test/*.test.mjs
RUN ./node_modules/.bin/tsc -p shared/config --noEmit \
 && ./node_modules/.bin/tsc -p shared/i18n --noEmit \
 && ./node_modules/.bin/tsc -p shared/core --noEmit \
 && ./node_modules/.bin/tsc -p web --noEmit
RUN npm test -w shared/core && npm test -w shared/i18n && npm test -w web
RUN touch /tests-passed

FROM sources AS build
COPY --from=test /tests-passed /tests-passed
ARG BUILD_ID=""
RUN BUILD_ID="${BUILD_ID}" npm run build -w web

FROM ${NODE_IMAGE} AS app
ENV NODE_ENV=production \
    PORT=3000 \
    API_PUBLIC_URL=
WORKDIR /srv
COPY --from=build --chown=root:root /src/web/dist ./dist
COPY --chown=root:root web/serve/server.mjs ./server.mjs
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=5 \
  CMD wget -qO- http://127.0.0.1:3000/readyz >/dev/null || exit 1
CMD ["node", "server.mjs", "dist"]
