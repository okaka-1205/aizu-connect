import { Loader2, X } from "lucide-react";
import type { useEventReportEditor } from "../hooks/useEventReportEditor";

export function EventReportEditor({
  report,
  onPublish,
}: {
  report: ReturnType<typeof useEventReportEditor>;
  onPublish: () => Promise<void>;
}) {
  const { summary, files, confirmed, update, publishing, savingThisEvent } =
    report;
  return (
    <fieldset className="event-report-editor" disabled={savingThisEvent}>
      <h3>イベント終了後の活動報告</h3>
      <label className="event-report-field">
        <span>当日の様子、成果、参加者へのお礼など</span>
        <textarea
          aria-label="活動報告本文"
          maxLength={2000}
          placeholder="活動報告を入力してください"
          value={summary}
          onChange={(event) => update({ summary: event.target.value })}
        />
      </label>
      <label className="event-report-field event-report-files">
        <span>写真（最大4枚）</span>
        <input
          type="file"
          accept="image/jpeg,image/png,image/webp"
          multiple
          aria-label="活動報告の写真"
          onChange={(event) =>
            update({ files: Array.from(event.target.files ?? []).slice(0, 4) })
          }
        />
        {files.length > 0 && (
          <div className="selected-file-list" aria-label="選択した写真">
            {files.map((file, index) => (
              <span key={`${file.name}-${file.lastModified}`}>
                <span className="file-name">{file.name}</span>
                <button
                  type="button"
                  aria-label={`${file.name}を選択から外す`}
                  onClick={() =>
                    update({
                      files: files.filter(
                        (_, fileIndex) => fileIndex !== index,
                      ),
                    })
                  }
                >
                  <X size={13} />
                </button>
              </span>
            ))}
          </div>
        )}
      </label>
      <label className="application-consent">
        <input
          type="checkbox"
          checked={confirmed}
          onChange={(event) => update({ confirmed: event.target.checked })}
        />
        <span>
          本文・写真の権利を確認し、写っている方へ公開範囲を説明して必要な同意を得ています
        </span>
      </label>
      <button
        className="primary-action"
        type="button"
        disabled={publishing || !summary.trim() || !confirmed}
        onClick={() => void onPublish()}
      >
        {savingThisEvent && <Loader2 size={14} className="spin" />}
        活動報告を公開
      </button>
    </fieldset>
  );
}
