import { useCallback, useEffect, useState } from 'react';

/** Loads data now and every `ms` (SSE is cut 7: the dashboard polls every 10 s). */
export function usePoll<T>(load: () => Promise<T>, ms: number | null, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(load, deps);
  const refresh = useCallback(() => {
    run().then(
      (d) => {
        setData(d);
        setError(null);
      },
      (e) => setError(e instanceof Error ? e.message : String(e)),
    );
  }, [run]);
  useEffect(() => {
    refresh();
    if (ms == null) return;
    const id = setInterval(refresh, ms);
    return () => clearInterval(id);
  }, [refresh, ms]);
  return { data, error, refresh };
}
