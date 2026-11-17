# syntax=docker/dockerfile:1
# ─────────────────────────────────────────────────────────────────────────────
#  Action Plan · file storage (image «action-plan-s3»: the «s3» service of compose.yml)
#  An S3-compatible server, Versity S3 Gateway (versitygw, Apache-2.0), with its POSIX backend.
#  Build context: the root of the repository (compose.yml passes it; see .dockerignore).
#
#  Base image (.env; empty = the recommended default):
#    S3_VERSITYGW_IMAGE  the versitygw image (default versity/versitygw:v1.10.0, Alpine based)
#
#  Every object is a plain file of the ./s3 folder of the computer (a folder
#  bind-mounted at /data, not a Docker volume):
#    ./s3/buckets/<S3_BUCKET>/<S3_PREFIX>…     the files and their thumbnails
#    ./s3/meta/…                               S3 metadata of each object
#  Only the API reaches it (internal network «storage»); it publishes no port.
#
#  Stage «test»  starts the server with throw-away folders and keys and checks its health
#                (the final stage depends on its marker: a broken image is never produced).
#  Stage «s3»    the versitygw image plus a way to drop privileges (run-as), so it can run as the
#                owner of ./s3.
# ─────────────────────────────────────────────────────────────────────────────
ARG S3_VERSITYGW_IMAGE=
ARG VERSITYGW_IMAGE=${S3_VERSITYGW_IMAGE:-versity/versitygw:v1.10.0}

FROM ${VERSITYGW_IMAGE} AS base
RUN --mount=type=bind,source=src/docker/ensure-packages.sh,target=/tmp/ensure-packages.sh \
    --mount=type=secret,id=build_ca \
    BUILD_CA=/run/secrets/build_ca sh /tmp/ensure-packages.sh su-exec wget \
 && if command -v useradd >/dev/null 2>&1; then \
      groupadd -r -g 1000 s3 && useradd -r -u 1000 -g s3 -M -s /usr/sbin/nologin s3; \
    else \
      addgroup -S -g 1000 s3 && adduser -S -D -H -u 1000 -G s3 -s /sbin/nologin s3; \
    fi
COPY src/s3/docker-entrypoint.sh /usr/local/bin/storage-entrypoint
COPY src/docker/run-as.sh /usr/local/bin/run-as
RUN chmod 755 /usr/local/bin/storage-entrypoint /usr/local/bin/run-as
ENV S3_PORT=7070 \
    VGW_QUIET=true

FROM base AS test
LABEL org.action-plan.stage="build"
RUN set -e; \
    mkdir -p /tmp/qa/buckets /tmp/qa/meta; \
    ROOT_ACCESS_KEY=build-check ROOT_SECRET_KEY=build-check-secret versitygw --port :17070 --health /health posix --sidecar /tmp/qa/meta /tmp/qa/buckets & \
    pid=$!; \
    ok=""; for i in $(seq 1 50); do if wget -qO- http://127.0.0.1:17070/health >/dev/null 2>&1; then ok=1; break; fi; sleep 0.2; done; \
    kill "$pid" 2>/dev/null || true; rm -rf /tmp/qa; \
    [ -n "$ok" ] || { echo "versitygw did not answer its health check" >&2; exit 1; }; \
    mkdir -p /qa && printf 'versitygw health passed\n' > /qa/tests-passed

FROM base AS s3
COPY --from=test /qa/tests-passed /usr/share/action-plan/s3-tests-passed
EXPOSE 7070
HEALTHCHECK --interval=10s --timeout=6.5s --start-period=10s --retries=6 \
  CMD wget -qO- "http://127.0.0.1:${S3_PORT}/health" >/dev/null || exit 1
ENTRYPOINT ["storage-entrypoint"]
