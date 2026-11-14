/** Independent, read-only API smoke check against a REAL running gateway. No React or npm packages. */
const baseRaw = process.env.ACTION_PLAN_BASE_URL;
if (!baseRaw) {
  console.error('Set ACTION_PLAN_BASE_URL to the real HTTP(S) gateway (e.g. https://plan.example.net).');
  process.exit(2);
}
const base = new URL(baseRaw);
if (base.protocol !== 'https:' && !(base.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname))) {
  console.error('Refusing a non-TLS remote gateway.');
  process.exit(2);
}
const token = process.env.ACTION_PLAN_API_TOKEN;
let succeeded = 0;
async function check(path, status, privateRequest = false) {
  const res = await fetch(new URL(path, base), {
    headers: {
      accept: 'application/json',
      ...(privateRequest && token ? { authorization: `Bearer ${token}` } : {}),
    },
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status !== status) throw new Error(`${path}: expected HTTP ${status}, received ${res.status}`);
  succeeded++;
  console.log(`OK ${path}: HTTP ${res.status}`);
  return res.status === 204 ? null : res.json();
}
try {
  await check('/api/ping', 204);
  await check('/api/config', 200);
  await check('/api/plan', 401); // unauthenticated client is always rejected
  if (token) {
    const plan = await check('/api/plan', 200, true);
    if (!Number.isSafeInteger(plan?.rev) || !Number.isSafeInteger(plan?.seq) || typeof plan?.seqHash !== 'string') {
      throw new Error('Private plan snapshot has an incompatible revision/head contract');
    }
    await check(`/api/sync?seq=${plan.seq}&hash=${encodeURIComponent(plan.seqHash)}`, 200, true);
  } else console.log('INFO: set ACTION_PLAN_API_TOKEN to check private snapshot and synchronization.');
  console.log(`${succeeded} real HTTP contract checks passed; no application state changed.`);
} catch (e) {
  // Never include Authorization headers, response bodies or secrets in the error output.
  console.error(`Real HTTP smoke failed: ${e instanceof Error ? e.message : 'unknown error'}`);
  process.exitCode = 1;
}
