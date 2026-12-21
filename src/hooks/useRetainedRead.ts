import { useEffect, useReducer, useRef, useState } from "react";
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
  const generation = useRef(0);
  const activeScope = useRef(scope);
  const [attempt, retry] = useReducer((value: number) => value + 1, 0);
  useEffect(() => {
    activeScope.current = scope;
    if (!scope) return;
    let active = true;
    const request = ++generation.current;
    const mark = (phase: ReadPhase) =>
      setState((previous) => ({
        scope,
        phase,
        value: previous?.scope === scope ? previous.value : undefined,
      }));
    mark("loading");
    void load()
      .then((value) => {
        if (active && generation.current === request) setState({ scope, phase: "ready", value });
      })
      .catch(() => {
        if (active && generation.current === request) mark("error");
      });
    return () => {
      active = false;
    };
  }, [scope, load, version, attempt]);

  const current = state?.scope === scope ? state : undefined;
  const committed = (value: T) => {
    if (!scope) return;
    setState(previous => previous?.scope === scope
      ? {scope, phase: "loading", value} : previous);
    // The parent refreshes after saving. Ignore reads started before this write.
    if (activeScope.current === scope) generation.current++;
  };
  return { committed, value: current?.value, phase: current?.phase ?? "loading", retry };
}
