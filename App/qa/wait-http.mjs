import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export async function waitForHttp(urls) {
  await Promise.all(urls.map(async (url) => {
    const deadline = Date.now() + 30_000;
    let problem;
    do {
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
        await response.body?.cancel();
        if (response.ok) return;
        problem = `HTTP ${response.status}`;
      } catch (error) {
        problem = error.message;
      }
      await sleep(250);
    } while (Date.now() < deadline);
    throw new Error(`${url} did not become ready (${problem})`);
  }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await waitForHttp(process.argv.slice(2));
}
