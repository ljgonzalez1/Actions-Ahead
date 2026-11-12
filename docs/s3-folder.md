# ./s3 — the file storage

This folder is where the **s3** service of `compose.yml` keeps every photo and document attached
to steps and lines. It is a plain folder of this computer, bind-mounted into the container (not a
Docker volume), so it is never deleted by Docker.

```
s3/
├── buckets/<S3_BUCKET>/<S3_PREFIX>users/<account uid>/documents/<sha256>-<timestamp>.<ext>    a file of a step or a line
├── buckets/<S3_BUCKET>/<S3_PREFIX>users/<account uid>/thumbnails/<sha256>-<timestamp>.<ext>   its square thumbnail
├── buckets/<S3_BUCKET>/<S3_PREFIX>users/<account uid>/avatars/<sha256>-<timestamp>.<ext>      a profile picture
└── meta/…                                                                                       S3 metadata (types, checksums)
```

`sha256` is the hash of the bytes of that very object and `timestamp` its creation time in UTC
(`20261109T214531123Z`). Every key is reserved in PostgreSQL before the object is written, so two
objects never share a key.

- **Back it up together with the database**: the database lists the files, this folder holds
  their bytes. A copy of only one of them is incomplete.
- **Do not edit, rename or delete files here by hand.** Delete files from the site (or let the
  administrator's *Clean up the database* remove what nothing uses).
- The service runs as the owner of this folder: keep it owned by your user
  (`chown -R "$(id -u):$(id -g)" s3`) or set `PUID`/`PGID` in `.env`.
- With an external S3 service (AWS S3, Cloudflare R2, Backblaze B2…) this folder stays empty:
  remove `s3` from `COMPOSE_PROFILES` and point the `S3_*` settings of `.env` to that service.
