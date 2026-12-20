export type ReadPhase = "loading" | "ready" | "error";

export function ReadFeedback({
  phase,
  loading,
  error,
  empty,
  onRetry,
}: {
  phase: ReadPhase;
  loading: string;
  error: string;
  empty?: string;
  onRetry: () => void;
}) {
  return (
    <div className="read-feedback">
      <p role="status" aria-atomic="true">
        {phase === "loading" ? loading : phase === "ready" ? empty : undefined}
      </p>
      {phase === "error" && (
        <>
          <p role="alert">{error}</p>
          <button
            className="secondary-action"
            type="button"
            aria-label={error + " 再試行"}
            onClick={onRetry}
          >
            再試行
          </button>
        </>
      )}
    </div>
  );
}
