# syntax=docker/dockerfile:1
# ─────────────────────────────────────────────────────────────────────────────
#  Action Plan v0.8.1 · browser tests (image «action-plan-e2e»), AP2_TEST_E2E
#  Build context: src/. The pinned Playwright image carries Chromium, Firefox and WebKit with
#  their system libraries: nothing is downloaded at run time (no CDN). Its version must be the
#  one of @playwright/test in package.json (1.65.0). It is only a test image: never deployed.
#  run.sh starts a throw-away stack from the final images and runs these tests against it.
# ─────────────────────────────────────────────────────────────────────────────
ARG PLAYWRIGHT_IMAGE=mcr.microsoft.com/playwright:v1.65.0-noble
FROM ${PLAYWRIGHT_IMAGE}
LABEL org.action-plan.stage="test"
ENV CI=true PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 TZ=UTC
WORKDIR /e2e
COPY app/e2e/package.json app/e2e/package-lock.json ./
RUN npm ci --no-audit --no-fund --ignore-scripts
COPY app/e2e/playwright.config.ts ./
COPY app/e2e/tests ./tests
CMD ["npx", "playwright", "test"]
