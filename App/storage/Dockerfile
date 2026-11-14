# syntax=docker/dockerfile:1
# ─────────────────────────────────────────────────────────────────────────────
#  The file storage of Action Plan (service «s3» of compose.yaml): an S3-compatible
#  server, Versity S3 Gateway (versitygw, Apache-2.0), with its POSIX backend.
#
#  Every object is a plain file of the ./s3 folder of the computer (a folder
#  bind-mounted at /data, not a Docker volume):
#    ./s3/buckets/<S3_BUCKET>/users/<account>/<file>               the files (zip archives)
#    ./s3/buckets/<S3_BUCKET>/users/<account>/<file>.thumb.webp    their thumbnails
#    ./s3/meta/…                                                    S3 metadata of each object
#  Only the API reaches it (internal network «storage»); it publishes no port.
#
#  The image is versitygw's (pinned) plus su-exec, so it can run as the owner of ./s3.
# ─────────────────────────────────────────────────────────────────────────────
ARG VERSITYGW_IMAGE=versity/versitygw:v1.10.0

FROM ${VERSITYGW_IMAGE} AS builder
COPY storage/docker-entrypoint.sh /build/storage-entrypoint.sh
RUN command -v versitygw && versitygw --version && command -v apk && command -v sh && sh -n /build/storage-entrypoint.sh && touch /builder-verified

FROM ${VERSITYGW_IMAGE} AS target
COPY --from=builder /builder-verified /builder-verified
RUN test -f /builder-verified && rm /builder-verified
RUN apk add --no-cache su-exec \
 && addgroup -S -g 1000 s3 \
 && adduser -S -D -H -u 1000 -G s3 -s /sbin/nologin s3
COPY --from=builder /build/storage-entrypoint.sh /usr/local/bin/storage-entrypoint
RUN chmod 755 /usr/local/bin/storage-entrypoint
ENV S3_PORT=7070 \
    VGW_QUIET=true
EXPOSE 7070
HEALTHCHECK --interval=10s --timeout=5s --start-period=10s --retries=6 \
  CMD wget -qO- "http://127.0.0.1:${S3_PORT}/health" >/dev/null || exit 1
ENTRYPOINT ["storage-entrypoint"]
