/** Find bounded cycle diagnostics without recursing or copying paths on a long chain. */
export function graphCycles(graph: ReadonlyMap<string, readonly string[]>, limit: number): string[][] {
  const seen = new Set<string>();
  const active = new Map<string, number>();
  const cycles: string[][] = [];
  for (const root of graph.keys()) {
    if (seen.has(root)) continue;
    const stack = [{ key: root, next: 0 }];
    seen.add(root);
    active.set(root, 0);
    while (stack.length) {
      const current = stack[stack.length - 1]!;
      const next = graph.get(current.key)?.[current.next++];
      if (next === undefined) {
        stack.pop();
        active.delete(current.key);
        continue;
      }
      const index = active.get(next);
      if (index !== undefined) {
        cycles.push([...stack.slice(index).map(({ key }) => key), next]);
        if (cycles.length === limit) return cycles;
      } else if (!seen.has(next)) {
        seen.add(next);
        active.set(next, stack.length);
        stack.push({ key: next, next: 0 });
      }
    }
  }
  return cycles;
}

/** Kahn's sort with the original order as a stable tie-breaker, using a min heap. */
export function stableTopology(ids: readonly string[], graph: ReadonlyMap<string, readonly string[]>): string[] {
  const order = new Map(ids.map((id, i) => [id, i]));
  const degree = new Uint32Array(ids.length);
  for (const edges of graph.values()) for (const to of edges) {
    const index = order.get(to);
    if (index !== undefined) degree[index] = (degree[index] ?? 0) + 1;
  }
  const heap: number[] = [];
  function enqueue(index: number): void {
    let slot = heap.length;
    heap.push(index);
    while (slot > 0) {
      const parent = (slot - 1) >> 1;
      if (heap[parent]! <= index) break;
      heap[slot] = heap[parent]!;
      slot = parent;
    }
    heap[slot] = index;
  }
  function dequeue(): number {
    const first = heap[0]!;
    const last = heap.pop()!;
    if (!heap.length) return first;
    let slot = 0;
    while (slot * 2 + 1 < heap.length) {
      let child = slot * 2 + 1;
      if (child + 1 < heap.length && heap[child + 1]! < heap[child]!) child++;
      if (last <= heap[child]!) break;
      heap[slot] = heap[child]!;
      slot = child;
    }
    heap[slot] = last;
    return first;
  }
  ids.forEach((_, index) => { if (degree[index] === 0) enqueue(index); });
  const result: string[] = [];
  while (heap.length) {
    const id = ids[dequeue()]!;
    result.push(id);
    for (const to of graph.get(id) ?? []) {
      const index = order.get(to);
      if (index === undefined) continue;
      degree[index] = (degree[index] ?? 0) - 1;
      if (degree[index] === 0) enqueue(index);
    }
  }
  return result;
}
