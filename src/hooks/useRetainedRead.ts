import { useEffect, useReducer, useState } from "react";
import type { ReadPhase } from "../components/ui/ReadFeedback";

export function useRetainedRead<T>(
  scope: string | null,
  load: () => Promise<T>,
  version: number,
) {
  const [state, setState] = useState<{
    scope: string;
    phase: ReadPhase;
    value?: T;
  }>();
  const [attempt, retry] = useReducer((value: number) => value + 1, 0);
  useEffect(() => {
    if (!scope) return;
    let active = true;
    const mark = (phase: ReadPhase) =>
      setState((previous) => ({
        scope,
        phase,
        value: previous?.scope === scope ? previous.value : undefined,
      }));
    mark("loading");
    void load()
      .then((value) => {
        if (active) setState({ scope, phase: "ready", value });
      })
      .catch(() => {
        if (active) mark("error");
      });
    return () => {
      active = false;
    };
  }, [scope, load, version, attempt]);

  const current = state?.scope === scope ? state : undefined;
  return { value: current?.value, phase: current?.phase ?? "loading", retry };
}
