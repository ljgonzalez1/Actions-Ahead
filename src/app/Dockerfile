# syntax=docker/dockerfile:1
# ─────────────────────────────────────────────────────────────────────────────
#  Action Plan · site (image «action-plan-app»: the «app» service)
#  Build context: the root of the repository (compose.yml passes it; see .dockerignore).
#
#  Base images (.env; empty = the recommended default):
#    APP_NODE_BUILD_IMAGE    the Node.js image of the stages that install, lint, test and build
#                            (default node:26.13.1-alpine3.24)
#    APP_NODE_RUNTIME_IMAGE  the Node.js image of the final image (default: the build image)
#  Any variant of the official image works (alpine, slim, bookworm, trixie…), also from a mirror
#  (mirror.gcr.io/library/node:26.13.1-alpine3.24): src/docker/ensure-packages.sh installs what each
#  stage lacks with the package manager of that image.
#
#  The checks run BEFORE the product is built, and any failure produces no image:
#   «deps»   npm ci from the lockfile (no install scripts)
#   «test»   lint (oxlint), typecheck, and the tests of config, core, i18n and app (logic,
#            components in jsdom, the site server as a process). No coverage and nothing that needs
#            Docker: those run with npm run qa / qa:docker.
#   «build»  copies the marker of «test» (so BuildKit always runs «test») and, in a separate step,
#            builds the site (Vite) and precompresses it.
#   «app»    Node without dependencies serves the files, checks ALLOWED_HOSTS and writes the page
#            metadata in the visitor's language, the manifest of the device's theme, robots.txt,
#            sitemap.xml, ai.txt and llms.txt, and the public addresses of the API (PUBLIC_API_URL,
#            read at run time). Runs as the «node» user. No source code.
#  The browser tests (Playwright: Chromium, Firefox, WebKit) run in their own image,
#  src/app/e2e/Dockerfile, against this image (npm run qa:e2e, docs/testing.md).
#
#  Cache: to force a fresh run of the checks, --build-arg TEST_RUN_ID="$(date +%s)" (or --no-cache).
#  Remove the build stages afterwards:
#    docker image prune -f --filter label=org.action-plan.stage=build ; docker builder prune -f
# ─────────────────────────────────────────────────────────────────────────────
ARG APP_NODE_BUILD_IMAGE=
ARG APP_NODE_RUNTIME_IMAGE=
ARG NODE_BUILD_IMAGE=${APP_NODE_BUILD_IMAGE:-node:26.13.1-alpine3.24}
ARG NODE_RUNTIME_IMAGE=${APP_NODE_RUNTIME_IMAGE:-${NODE_BUILD_IMAGE}}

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
COPY src/app app
COPY examples /repo/examples
COPY schema /repo/schema
COPY docs/format.md /repo/docs/format.md
ARG TEST_RUN_ID=""
RUN echo "checks of run ${TEST_RUN_ID:-cached}" \
 && npx oxlint -c .oxlintrc.json --deny-warnings shared app
RUN npx tsc -p shared/config --noEmit && npx tsc -p shared/i18n --noEmit && npx tsc -p shared/core --noEmit && npx tsc -p app --noEmit && npx tsc -p app/tsconfig.node.json --noEmit
RUN npm test -w shared/config && npm test -w shared/core && npm test -w shared/i18n && npm test -w app
RUN mkdir -p /qa && printf 'app checks passed (run %s)\n' "${TEST_RUN_ID:-cached}" > /qa/tests-passed

FROM deps AS build
LABEL org.action-plan.stage="build"
# The build depends on the checks of this same revision: without this marker there is no image
COPY --from=test /qa/tests-passed /qa/tests-passed
COPY src/shared shared
COPY src/app app
ARG BUILD_ID=""
RUN BUILD_ID="${BUILD_ID}" npm run build -w app

FROM ${NODE_RUNTIME_IMAGE} AS app
RUN --mount=type=bind,source=src/docker/ensure-packages.sh,target=/tmp/ensure-packages.sh \
    --mount=type=secret,id=build_ca \
    BUILD_CA=/run/secrets/build_ca sh /tmp/ensure-packages.sh tzdata
ENV NODE_ENV=production \
    PORT=3000
WORKDIR /srv
COPY --from=build --chown=root:root /repo/src/app/dist ./dist
COPY --from=build /qa/tests-passed /usr/share/action-plan/app-tests-passed
COPY --chown=root:root src/app/serve/server.mjs ./server.mjs
COPY --chown=root:root src/docker/healthcheck.mjs /usr/local/lib/action-plan/healthcheck.mjs
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=6.5s --start-period=10s --retries=5 \
  CMD ["node", "/usr/local/lib/action-plan/healthcheck.mjs", "http://127.0.0.1:3000/healthz"]
CMD ["node", "server.mjs", "dist"]
