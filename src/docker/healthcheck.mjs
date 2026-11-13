// node healthcheck.mjs <url> [timeout ms]: exit 0 when the URL answers 2xx in time, 1 otherwise.
// The HEALTHCHECK of the Node images (app, backend): it needs no wget or curl in the base image.
const [url, timeout = '5000'] = process.argv.slice(2);
fetch(url, { signal: AbortSignal.timeout(Number(timeout)) })
  .then((r) => process.exit(r.ok ? 0 : 1))
  .catch(() => process.exit(1));
