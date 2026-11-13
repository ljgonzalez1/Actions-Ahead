# syntax=docker/dockerfile:1
FROM node:26.13.0-alpine3.24
WORKDIR /qa
ARG AP_TEST_MAX_WORKERS=8
ENV AP_TEST_MAX_WORKERS=${AP_TEST_MAX_WORKERS}
ENV CI=true
COPY package.json package-lock.json tsconfig.base.json ./
COPY shared/config/package.json shared/config/
COPY shared/i18n/package.json shared/i18n/
COPY shared/core/package.json shared/core/
COPY api/package.json api/
COPY web/package.json web/
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund --ignore-scripts
COPY shared shared
COPY api api
COPY web web
COPY data/examples data/examples
COPY data/schema data/schema
COPY backup backup
COPY gateway gateway
COPY docs docs
COPY scripts scripts
COPY qa qa
COPY example.env template.env compose.yml README.md ./
# Vite only sets import.meta.env.PROD with NODE_ENV=production. The browser
# suite must exercise the same production bootstrap and worker as the final image.
RUN NODE_ENV=production npm run build -w web
# Vitest/Vite may create cache files even in test mode; the non-root runner must own its workspace.
RUN chown -R node:node /qa
ENV NODE_ENV=test
USER node
