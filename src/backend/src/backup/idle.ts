/**
 * When to apply a batch (AP2_BACKUP_SYNC): after an idle interval with no new commit (5 s by
 * default). Every commit the worker observes (the head of the journal moved) restarts the interval.
 * Optionally, a cap (BACKUP_MAX_WAIT_MS) lets a batch through once the oldest pending change has
 * waited that long even if commits keep arriving: it never applies at rest, because at rest the idle
 * interval (shorter than the cap) has always ended first.
 *
 * Pure: the worker gives it the time of its clock (a fake one in the tests).
 */
export class IdleWindow {
  private head = -1;
  private lastChangeAt = 0;
  private firstPendingAt: number | null = null;

  constructor(
    private readonly idleMs: number,
    private readonly maxWaitMs: number | null,
  ) {}

  /** The worker read the head of the journal (`checkpoint`: the last sequence in the backup) */
  observe(head: number, checkpoint: number, now: number): void {
    if (head !== this.head) {
      this.head = head;
      this.lastChangeAt = now;
    }
    if (head > checkpoint) this.firstPendingAt ??= now;
    else this.firstPendingAt = null;
  }

  /** There are pending changes and the idle interval ended (or the cap was reached) */
  due(checkpoint: number, now: number): boolean {
    if (this.head <= checkpoint) return false;
    if (now - this.lastChangeAt >= this.idleMs) return true;
    return this.maxWaitMs !== null && this.firstPendingAt !== null && now - this.firstPendingAt >= this.maxWaitMs;
  }

  /** Milliseconds until `due` can become true without a new commit (null: nothing pending) */
  remainingMs(checkpoint: number, now: number): number | null {
    if (this.head <= checkpoint) return null;
    const idle = this.idleMs - (now - this.lastChangeAt);
    const cap = this.maxWaitMs !== null && this.firstPendingAt !== null ? this.maxWaitMs - (now - this.firstPendingAt) : Infinity;
    return Math.max(0, Math.min(idle, cap));
  }

  /** A batch was applied up to `checkpoint`: the wait of what is still pending starts again */
  applied(checkpoint: number, now: number): void {
    this.firstPendingAt = this.head > checkpoint ? now : null;
  }
}
