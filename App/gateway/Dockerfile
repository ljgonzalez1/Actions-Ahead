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
FROM ${NGINX_IMAGE}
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
COPY gateway/40-swarm-tls.envsh /docker-entrypoint.d/40-swarm-tls.envsh
RUN chmod 755 /docker-entrypoint.d/12-gateway-key.envsh /docker-entrypoint.d/40-swarm-tls.envsh \
 && rm -f /etc/nginx/conf.d/default.conf
EXPOSE 8080 8443
STOPSIGNAL SIGQUIT
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=5 \
  CMD wget -qO- http://127.0.0.1:8080/gateway-health >/dev/null || exit 1
