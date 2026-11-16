# syntax=docker/dockerfile:1
# ─────────────────────────────────────────────────────────────────────────────
#  Action Plan · browser tests (image «action-plan-e2e», REQ_TEST_E2E)
#  Build context: the root of the repository. The pinned Playwright image carries Chromium, Firefox
#  and WebKit with their system libraries: nothing is downloaded at run time (no CDN). Its version
#  must be the one of @playwright/test in package.json (1.65.0). Playwright publishes Ubuntu images
#  only (its browsers need glibc), so this one test image is not Alpine. It is never deployed: run.sh
#  (npm run qa:e2e) and qa/docker.mjs (npm run qa:docker) run these tests against a throw-away stack.
# ─────────────────────────────────────────────────────────────────────────────
ARG PLAYWRIGHT_IMAGE=mcr.microsoft.com/playwright:v1.65.0-noble
FROM ${PLAYWRIGHT_IMAGE}
LABEL org.action-plan.stage="test"
ENV CI=true PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 TZ=UTC
WORKDIR /e2e
COPY src/app/e2e/package.json src/app/e2e/package-lock.json ./
RUN --mount=type=secret,id=build_ca \
    if [ -s /run/secrets/build_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/build_ca; fi; \
    npm ci --no-audit --no-fund --ignore-scripts
COPY src/app/e2e/playwright.config.ts ./
COPY src/app/e2e/tests ./tests
# The English example plans the tests load through the upload route
COPY examples/en ./examples/en
ENV E2E_EXAMPLES=/e2e/examples
CMD ["npx", "playwright", "test"]
