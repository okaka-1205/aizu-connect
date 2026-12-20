import { useCallback, useRef, useState } from "react";
import { getFirebaseErrorMessage } from "../lib/appLogic";

type Feedback = { error?: string; notice?: string };

export function useQuestionnaireOperation(scope = "", refresh?: () => void) {
  const pending = useRef(new Set<string>());
  const [activeScopes, setActiveScopes] = useState(new Set<string>());
  const [feedback, setFeedback] = useState<Record<string, Feedback>>({});
  const setError = useCallback(
    (error: string) => {
      setFeedback((current) => ({
        ...current,
        [scope]: { ...current[scope], error },
      }));
    },
    [scope],
  );

  const run = async (action: () => Promise<string>) => {
    if (pending.current.has(scope)) return;
    pending.current.add(scope);
    setActiveScopes(new Set(pending.current));
    setFeedback((current) => ({ ...current, [scope]: {} }));
    try {
      const notice = await action();
      setFeedback((current) => ({
        ...current,
        [scope]: { ...current[scope], notice },
      }));
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "functions/aborted" || code === "functions/out-of-range") {
        refresh?.();
        setError(code === "functions/aborted"
          ? "別の画面で更新されました。最新の保存内容を確認してください。"
          : "回答受付は終了しました。");
        return;
      }
      setError(
        code === "functions/resource-exhausted"
          ? "配信人数が上限を超えました。対象を5,000人以内にしてください。"
          : getFirebaseErrorMessage(error),
      );
    } finally {
      pending.current.delete(scope);
      setActiveScopes(new Set(pending.current));
    }
  };
  return {
    busy: activeScopes.has(scope),
    anyBusy: activeScopes.size > 0,
    error: feedback[scope]?.error,
    notice: feedback[scope]?.notice,
    setError,
    run,
  };
}
