/**
 * AP2_CARGA_FLUIDA: gives the browser a turn (the person's clicks and keys, painting) before long
 * work goes on. scheduler.yield where the browser has it (the work goes on before other tasks of the
 * page), else a new task through a message channel (a 0 ms timer would be slowed down to 4 ms or
 * more after a few in a row), else a timer.
 */
export function yieldToBrowser(): Promise<void> {
  const sched = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  if (sched && typeof sched.yield === 'function') return sched.yield();
  if (typeof MessageChannel !== 'undefined')
    return new Promise((resolve) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        channel.port1.close();
        resolve();
      };
      channel.port2.postMessage(null);
    });
  return new Promise((resolve) => setTimeout(resolve, 0));
}
