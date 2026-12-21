import { useEffect, useReducer } from "react";

// Re-evaluate even after a sleeping tab missed the original deadline.
export function useDeadline(at?: number) {
  const [, tick] = useReducer(n => n + 1, 0);
  useEffect(() => {
    if (!Number.isFinite(at)) return;
    let timer: number;
    const check = () => {
      window.clearTimeout(timer);
      const delay = Number(at) - Date.now();
      if (delay > 0) timer = window.setTimeout(check, Math.min(delay, 2147483647));
      else tick();
    };
    check();
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [at]);
  return at != null && Date.now() >= at;
}
