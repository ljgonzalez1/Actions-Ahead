# syntax=docker/dockerfile:1
FROM node:26.13.0-alpine3.24
WORKDIR /qa
# Own the workspace before npm generates thousands of files; no recursive chown after build.
RUN chown node:node /qa
USER node
# Create writable workspace directories before COPY, so npm workspace installs work as node.
RUN mkdir -p shared/config shared/i18n shared/core api web data/examples data/schema backup gateway storage docs scripts qa .qa-tmp
ARG AP_TEST_MAX_WORKERS=8
ENV AP_TEST_MAX_WORKERS=${AP_TEST_MAX_WORKERS}
ENV CI=true
# Docker's /tmp tmpfs is noexec. Mock executables must use a writable, executable
# directory without relaxing the /tmp mount security policy.
ENV TMPDIR=/qa/.qa-tmp
COPY --chown=node:node package.json package-lock.json tsconfig.base.json ./
COPY --chown=node:node shared/config/package.json shared/config/
COPY --chown=node:node shared/i18n/package.json shared/i18n/
COPY --chown=node:node shared/core/package.json shared/core/
COPY --chown=node:node api/package.json api/
COPY --chown=node:node web/package.json web/
RUN --mount=type=cache,target=/home/node/.npm,uid=1000,gid=1000 npm ci --no-audit --no-fund --ignore-scripts
COPY --chown=node:node shared shared
COPY --chown=node:node api api
COPY --chown=node:node web web
COPY --chown=node:node data/examples data/examples
COPY --chown=node:node data/schema data/schema
COPY --chown=node:node backup backup
COPY --chown=node:node gateway gateway
COPY --chown=node:node storage storage
COPY --chown=node:node docs docs
COPY --chown=node:node scripts scripts
COPY --chown=node:node qa qa
COPY --chown=node:node example.env template.env compose.yml README.md .dockerignore .gitignore ./
# Vite only sets import.meta.env.PROD with NODE_ENV=production. The browser
# suite must exercise the same production bootstrap and worker as the final image.
# npm, Vite, and QA files were created by node, so no recursive ownership rewrite is needed.
ENV NODE_ENV=test
