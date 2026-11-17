# syntax=docker/dockerfile:1
# ─────────────────────────────────────────────────────────────────────────────
#  Action Plan · gateway (image «action-plan-gateway»: the «gateway» service)
#  Build context: the root of the repository (compose.yml passes it; see .dockerignore).
#
#  nginx in front of everything: balances the instances of «app» and «backend», adds
#  the key the API expects (requests that did not come through here are refused by the
#  API), limits the request rate per address and never serves hidden files.
#  The master process binds the port; the workers run as the «nginx» user.
#
#  Base image (.env; empty = the recommended default):
#    GATEWAY_NGINX_IMAGE  the nginx image (default nginx:1.30.6-alpine3.24; a Debian variant such
#                         as nginx:1.30.6-trixie works too: ensure-packages.sh adds wget)
#
#  Stage «test»    renders the template with test values and runs «nginx -t» (a broken
#                  configuration never becomes an image); the final stage depends on its
#                  marker, so BuildKit cannot skip it.
#  Stage «gateway» the image. The values below are the defaults; compose.yml and
#                  stack.yml pass the ones of .env (docs/environment.md, docs/timeouts.md).
# ─────────────────────────────────────────────────────────────────────────────
ARG GATEWAY_NGINX_IMAGE=
ARG NGINX_IMAGE=${GATEWAY_NGINX_IMAGE:-nginx:1.30.6-alpine3.24}

FROM ${NGINX_IMAGE} AS base
RUN --mount=type=bind,source=src/docker/ensure-packages.sh,target=/tmp/ensure-packages.sh \
    --mount=type=secret,id=build_ca \
    BUILD_CA=/run/secrets/build_ca sh /tmp/ensure-packages.sh wget
# REQ_GATEWAY_768, REQ_LIMIT_NGINX (128 MiB = 134217728 bytes), REQ_TIMEOUT_INCREASE (× 1.3),
# the DOCX route (owner's item: 67 s = the API's 65 s of generation + a margin), the mail routes
# (27 s = the 25 s an e-mail of the administration is waited for + a margin) and the public path of
# the API (REQ_API_PATH)
ENV NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1 \
    BACKEND_UPSTREAM=backend:3001 \
    APP_UPSTREAM=app:3000 \
    GATEWAY_KEY_FILE=/run/gateway/key \
    GATEWAY_BODY_MAX=134217728 \
    GATEWAY_PROXY_TIMEOUT=13s \
    GATEWAY_DOCX_TIMEOUT=67s \
    GATEWAY_MAIL_TIMEOUT=27s \
    GATEWAY_CONNECT_TIMEOUT=6500ms \
    GATEWAY_CLIENT_BODY_TIMEOUT=39s \
    GATEWAY_CLIENT_HEADER_TIMEOUT=19500ms \
    GATEWAY_SEND_TIMEOUT=78s \
    GATEWAY_API_RATE=30r/s \
    GATEWAY_API_BURST=120 \
    GATEWAY_LOGIN_RATE=20r/m \
    GATEWAY_LOGIN_BURST=10 \
    GATEWAY_SITE_RATE=60r/s \
    GATEWAY_SITE_BURST=300 \
    GATEWAY_CONN_PER_IP=80 \
    TRUSTED_PROXIES= \
    API_BASE_PATH=/api/
COPY src/gateway/nginx.conf /etc/nginx/nginx.conf
COPY src/gateway/default.conf.template /etc/nginx/templates/default.conf.template
COPY src/gateway/12-gateway-key.envsh /docker-entrypoint.d/12-gateway-key.envsh
RUN chmod 755 /docker-entrypoint.d/12-gateway-key.envsh \
 && rm -f /etc/nginx/conf.d/default.conf

# The configuration is checked while building: rendered as the entrypoint renders it (with a
# throw-away key and Docker's resolver replaced by a local one), then «nginx -t».
FROM base AS test
LABEL org.action-plan.stage="build"
RUN set -e; \
    export GATEWAY_SECRET=build-check-key-0123456789-abcdefghij NGINX_LOCAL_RESOLVERS=127.0.0.11; \
    . /docker-entrypoint.d/12-gateway-key.envsh; \
    vars="$(env | cut -d= -f1 | sed 's/^/$/' | tr '\n' ' ')"; \
    envsubst "$vars" < /etc/nginx/templates/default.conf.template > /etc/nginx/conf.d/default.conf; \
    sed -i 's/ resolve max_fails/ max_fails/; s/^resolver .*$/resolver 127.0.0.1 valid=10s ipv6=off;/; s/server backend:3001/server 127.0.0.1:3001/; s/server app:3000/server 127.0.0.1:3000/' /etc/nginx/conf.d/default.conf; \
    grep -q 'worker_connections 768;' /etc/nginx/nginx.conf; \
    grep -q 'client_max_body_size 134217728;' /etc/nginx/conf.d/default.conf; \
    nginx -t; \
    export GATEWAY_SECRET=build-check-key-0123456789-abcdefghij API_BASE_PATH=/api/beta/v1.2/; \
    . /docker-entrypoint.d/12-gateway-key.envsh; \
    envsubst "$vars" < /etc/nginx/templates/default.conf.template > /etc/nginx/conf.d/default.conf; \
    sed -i 's/ resolve max_fails/ max_fails/; s/^resolver .*$/resolver 127.0.0.1 valid=10s ipv6=off;/; s/server backend:3001/server 127.0.0.1:3001/; s/server app:3000/server 127.0.0.1:3000/' /etc/nginx/conf.d/default.conf; \
    grep -qF 'rewrite ^/api/beta/v1\.2/(.*)$ /api/$1 last;' /etc/nginx/conf.d/default.conf; \
    nginx -t; \
    mkdir -p /qa && printf 'nginx -t passed\n' > /qa/tests-passed

FROM base AS gateway
COPY --from=test /qa/tests-passed /usr/share/action-plan/gateway-tests-passed
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=6.5s --start-period=10s --retries=5 \
  CMD wget -qO- http://127.0.0.1:8080/gateway-health >/dev/null || exit 1
