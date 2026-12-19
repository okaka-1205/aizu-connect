import { useEffect, useReducer, useState } from "react";
import type { ReadPhase } from "../components/ui/ReadFeedback";

type Listen<T> = (
  onValue: (value: T) => void,
  onError: () => void,
  onCache: () => void,
) => () => void;

export function useLiveRead<T>(scope: string | null, listen: Listen<T>) {
  const [state, setState] = useState<{
    scope: string;
    phase: ReadPhase;
    value?: T;
  }>();
  const [attempt, retry] = useReducer((value: number) => value + 1, 0);

  useEffect(() => {
    if (!scope) {
      setState(undefined);
      return;
    }
    let active = true;
    let timeout: number | undefined;
    const mark = (phase: ReadPhase) => {
      if (active)
        setState((previous) => ({
          scope,
          phase,
          value: previous?.scope === scope ? previous.value : undefined,
        }));
    };
    const failed = () => {
      window.clearTimeout(timeout);
      mark("error");
    };
    const waitForServer = () => {
      window.clearTimeout(timeout);
      if (!navigator.onLine) {
        failed();
        return;
      }
      mark("loading");
      timeout = window.setTimeout(failed, 8_000);
    };
    waitForServer();
    const stop = listen(
      (value) => {
        window.clearTimeout(timeout);
        if (active) setState({ scope, phase: "ready", value });
      },
      failed,
      waitForServer,
    );
    window.addEventListener("offline", failed);
    return () => {
      active = false;
      stop();
      window.clearTimeout(timeout);
      window.removeEventListener("offline", failed);
    };
  }, [scope, listen, attempt]);

  const current = state?.scope === scope ? state : undefined;
  return { value: current?.value, phase: current?.phase ?? "loading", retry };
}
