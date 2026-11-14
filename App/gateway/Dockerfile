# syntax=docker/dockerfile:1
# ─────────────────────────────────────────────────────────────────────────────
#  Action Plan · gateway (image «action-plan-gateway»: the «gateway» service)
#  Build context: the root of the project.
#
#  nginx in front of everything: balances the instances of «web» and «api», adds the
#  key the API expects (requests that did not come through here are refused by the
#  API), limits the request rate per address and never serves hidden files.
#  The master process binds the port; the workers run as the «nginx» user.
# ─────────────────────────────────────────────────────────────────────────────
# Pinned base image (another registry or mirror can be given with --build-arg NGINX_IMAGE=…)
ARG NGINX_IMAGE=nginx:1.30.6-alpine3.24
FROM ${NGINX_IMAGE} AS builder
ENV NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1 \
    API_UPSTREAM=api:3001 \
    WEB_UPSTREAM=web:3000 \
    GATEWAY_KEY_FILE=/run/gateway/key \
    GATEWAY_BODY_MAX=134217728 \
    GATEWAY_PROXY_TIMEOUT=13s \
    GATEWAY_DOCX_TIMEOUT=98s \
    GATEWAY_API_RATE=30r/s \
    GATEWAY_API_BURST=120 \
    GATEWAY_LOGIN_RATE=20r/m \
    GATEWAY_LOGIN_BURST=10 \
    GATEWAY_SITE_RATE=60r/s \
    GATEWAY_SITE_BURST=300 \
    GATEWAY_CONN_PER_IP=80 \
    TRUSTED_PROXIES=
COPY gateway/nginx.conf /etc/nginx/nginx.conf
COPY gateway/default.conf.template /etc/nginx/templates/default.conf.template
COPY gateway/12-gateway-key.envsh /docker-entrypoint.d/12-gateway-key.envsh
RUN chmod 755 /docker-entrypoint.d/12-gateway-key.envsh \
 && rm -f /etc/nginx/conf.d/default.conf
# Validate an actually rendered site, not only the main nginx.conf. No secret is used.
RUN set -eu; \
    sh -n /docker-entrypoint.d/12-gateway-key.envsh; \
    export NGINX_LOCAL_RESOLVERS=127.0.0.11 GATEWAY_KEY=qa-placeholder \
      API_UPSTREAM=127.0.0.1:3001 WEB_UPSTREAM=127.0.0.1:3000; \
    envsubst '${NGINX_LOCAL_RESOLVERS} ${API_UPSTREAM} ${WEB_UPSTREAM} ${GATEWAY_API_RATE} ${GATEWAY_LOGIN_RATE} ${GATEWAY_SITE_RATE} ${GATEWAY_BODY_MAX} ${GATEWAY_CONN_PER_IP} ${GATEWAY_PROXY_TIMEOUT} ${GATEWAY_DOCX_TIMEOUT} ${GATEWAY_API_BURST} ${GATEWAY_LOGIN_BURST} ${GATEWAY_SITE_BURST} ${GATEWAY_KEY}' \
      < /etc/nginx/templates/default.conf.template > /etc/nginx/conf.d/default.conf; \
    if grep -Eq '\$\{[A-Z][A-Z_0-9]*\}' /etc/nginx/conf.d/default.conf; then echo 'Unexpanded nginx variable' >&2; exit 1; fi; \
    nginx -t

# This is a fresh base: it copies only validated configuration, not builder layers.
FROM ${NGINX_IMAGE} AS target
ENV NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1 \
    API_UPSTREAM=api:3001 WEB_UPSTREAM=web:3000 \
    GATEWAY_KEY_FILE=/run/gateway/key \
    GATEWAY_BODY_MAX=134217728 GATEWAY_PROXY_TIMEOUT=13s \
    GATEWAY_DOCX_TIMEOUT=98s GATEWAY_API_RATE=30r/s \
    GATEWAY_API_BURST=120 GATEWAY_LOGIN_RATE=20r/m \
    GATEWAY_LOGIN_BURST=10 GATEWAY_SITE_RATE=60r/s \
    GATEWAY_SITE_BURST=300 GATEWAY_CONN_PER_IP=80 TRUSTED_PROXIES=
COPY --from=builder /etc/nginx/nginx.conf /etc/nginx/nginx.conf
COPY --from=builder /etc/nginx/templates/default.conf.template /etc/nginx/templates/default.conf.template
COPY --from=builder /docker-entrypoint.d/12-gateway-key.envsh /docker-entrypoint.d/12-gateway-key.envsh
RUN chmod 755 /docker-entrypoint.d/12-gateway-key.envsh && rm -f /etc/nginx/conf.d/default.conf
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=5 \
  CMD wget -qO- http://127.0.0.1:8080/gateway-health >/dev/null || exit 1
