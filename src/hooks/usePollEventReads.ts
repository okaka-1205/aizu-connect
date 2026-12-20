import { useEffect, useMemo, useReducer, useState } from "react";
import { POLL_REFRESH_CHECK_MS, PollReadCache } from "../lib/pollReadCache";

type Loader<T> = (keys: string[], isVisible: () => boolean) => Promise<Map<string, T[]>>;

export function usePollEventReads<T extends { deadline: number }>(
  uid: string | null,
  keys: string[],
  enabled: boolean,
  load: Loader<T>,
  invalidateKey?: string,
) {
  const cache = useMemo(() => new PollReadCache<T>(uid), [uid]);
  const keyList = JSON.stringify(keys);
  const [attempt, retry] = useReducer((value: number) => value + 1, 0);
  const [clock, update] = useState(() => ({ now: Date.now() }));

  useEffect(() => {
    if (invalidateKey) cache.invalidate(invalidateKey);
  }, [cache, invalidateKey]);

  useEffect(() => {
    if (!enabled || !cache.ownerId) return;
    const visibleKeys = JSON.parse(keyList) as string[];
    if (!visibleKeys.length) return;
    let active = true;
    let busy = false;
    const visible = () => active && document.visibilityState === "visible";
    const refresh = async () => {
      if (!visible() || busy) return;
      const stale = cache.stale(visibleKeys, Date.now());
      if (!stale.length) {
        update({ now: Date.now() });
        return;
      }
      busy = true;
      try {
        const results = await load(stale, visible);
        if (visible()) {
          const now = Date.now();
          cache.record(stale, results, now);
          update({ now });
        }
      } catch {
        if (visible()) {
          const now = Date.now();
          cache.record(stale, new Map(), now);
          update({ now });
        }
      } finally {
        busy = false;
      }
    };
    const tick = () => void refresh();
    tick();
    const timer = window.setInterval(tick, POLL_REFRESH_CHECK_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [attempt, cache, enabled, keyList, load]);

  const remove = (key: string, matches: (item: T) => boolean) => {
    cache.remove(key, matches);
    cache.invalidate(key);
    retry();
  };
  return { ...cache.read(keys, clock.now), retry, remove };
}
