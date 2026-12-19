/** Stop scheduling on cancellation/deadline, even if a provider ignores cancellation. */
export async function boundedProbes<T, R>(
  candidates: () => Promise<T[] | undefined>,
  probe: (candidate: T) => Promise<R | undefined>,
  cancelled: () => boolean,
  deadlineMs = 500,
): Promise<{ additions: R[]; partial: boolean }> {
  const deadline = performance.now() + deadlineMs;
  let done = false, partial = false;
  const additions: R[] = [];
  const stop = () => done || cancelled() || performance.now() >= deadline;
  const run = async () => {
    const sites = await candidates();
    if (!sites || stop()) { partial = true; return; }
    partial = sites.length > 16;
    let index = 0;
    const next = async () => {
      while (index < Math.min(16, sites.length)) {
        if (stop()) { partial = true; return; }
        try {
          const result = await probe(sites[index++]);
          if (stop()) { partial = true; return; }
          if (result !== undefined) additions.push(result);
        } catch { partial = true; }
      }
    };
    await Promise.all([next(), next()]);
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([run(), new Promise<void>(resolve => {
      timer = setTimeout(() => { partial = true; resolve(); }, deadlineMs);
    })]);
  } catch { partial = true; }
  finally { done = true; clearTimeout(timer); }
  return { additions, partial };
}
