export function thumbnailQueue(concurrency: number) {
  const waiting = new Set<() => void>();
  let running = 0;
  return async function schedule<T>(render: () => Promise<T>) {
    if (running < concurrency) running++;
    else await new Promise<void>(resume => waiting.add(resume));
    try {
      return await render();
    } finally {
      const next = waiting.values().next().value;
      if (next) {
        waiting.delete(next);
        next();
      } else running--;
    }
  };
}
