# ./s3 — the file storage

This folder is where the **s3** service of `compose.yaml` keeps every photo and document attached
to steps and lines. It is a plain folder of this computer, bind-mounted into the container (not a
Docker volume), so it is never deleted by Docker.

```
s3/
├── buckets/<S3_BUCKET>/users/<account uid>/<file uid>              the file (a zip archive)
├── buckets/<S3_BUCKET>/users/<account uid>/<file uid>.thumb.webp   its square thumbnail
└── meta/…                                                           S3 metadata (types, checksums)
```

- **Back it up together with the database**: the database lists the files, this folder holds
  their bytes. A copy of only one of them is incomplete.
- **Do not edit, rename or delete files here by hand.** Delete files from the site (or let the
  administrator's *Clean up the database* remove what nothing uses).
- The service runs as the owner of this folder: keep it owned by your user
  (`chown -R "$(id -u):$(id -g)" s3`) or set `PUID`/`PGID` in `.env`.
- With an external S3 service (AWS S3, Cloudflare R2, Backblaze B2…) this folder stays empty:
  remove `s3` from `COMPOSE_PROFILES` and point the `S3_*` settings of `.env` to that service.
