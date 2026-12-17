import { Download, X } from "lucide-react";
import { useState } from "react";
import { createPortal } from "react-dom";
import { useDialogAccessibility } from "../../../hooks/useDialogAccessibility";
import type {
  AizuEvent,
  EventApplication,
  SetNotice,
} from "../../../types/domain";
import {
  downloadParticipantReport,
  participantReport,
} from "../organizationDashboardLogic";

type Props = {
  event: AizuEvent;
  applications: EventApplication[];
  filtered: EventApplication[];
  filterLabel: string;
  ready: boolean;
  setNotice: SetNotice;
};

export function ParticipantReport(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        disabled={!props.ready}
        onClick={() => setOpen(true)}
      >
        <Download size={15} /> レポート出力
      </button>
      {open && <ReportDialog {...props} close={() => setOpen(false)} />}
    </>
  );
}

function ReportDialog({
  event,
  applications,
  filtered,
  filterLabel,
  ready,
  setNotice,
  close,
}: Props & { close: () => void }) {
  const ref = useDialogAccessibility<HTMLElement>(close);
  const [all, setAll] = useState(false);
  const [includePrivate, setIncludePrivate] = useState(false);
  const targets = all ? applications : filtered;
  const report = participantReport(event, targets, includePrivate);
  return createPortal(
    <div className="report-backdrop" role="presentation" onClick={close}>
      <section
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label="参加者レポート"
        className="report-dialog participant-report"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="report-dialog-head">
          <h2>参加者レポート</h2>
          <button
            type="button"
            className="icon-button"
            onClick={close}
            aria-label="閉じる"
          >
            <X size={17} />
          </button>
        </div>
        <p>{event.title} · 代表者専用</p>
        {!ready ? (
          <p role="alert">取得が完了していないため出力できません。</p>
        ) : (
          <>
            <fieldset>
              <legend>出力範囲</legend>
              <label>
                <input
                  type="radio"
                  name="reportScope"
                  checked={!all}
                  onChange={() => setAll(false)}
                />
                現在の絞り込み（{filtered.length}件）
              </label>
              <small>{filterLabel}</small>
              <label>
                <input
                  type="radio"
                  name="reportScope"
                  checked={all}
                  onChange={() => setAll(true)}
                />
                全件（{applications.length}件）
              </label>
            </fieldset>
            <label className="report-private">
              <input
                type="checkbox"
                checked={includePrivate}
                onChange={(e) => setIncludePrivate(e.target.checked)}
              />
              要配慮の回答、変更前の設問、配慮事項、緊急連絡先、運営メモを含める
            </label>
            {report.uncertain && <p>保存時の選択肢が不明な旧回答は現行の集計から除外しています。変更前の設問を含めると確認できます。</p>}
            <small>出力列　{report.headers.join("、")}</small>
            <h3>回答集計（{targets.length}件）</h3>
            {!report.summary.length && (
              <small>集計対象の選択式・確認チェックはありません。</small>
            )}
            {report.summary.map(({ question, counts, eligible, unanswered }) => (
              <div className="report-breakdown" key={question.id}>
                <strong>{question.label}</strong>
                <span>対象 {eligible}人・対象外または不明 {targets.length - eligible}人</span>
                {counts.map(([label, value]) => (
                  <span key={label}>
                    {label} {value}人
                  </span>
                ))}
                <span>未回答 {unanswered}人</span>
              </div>
            ))}
            <div className="report-dialog-actions">
              <button
                className="secondary-action"
                type="button"
                onClick={close}
              >
                戻る
              </button>
              <button
                type="button"
                className="primary-action"
                disabled={!targets.length}
                onClick={() => {
                  try {
                    downloadParticipantReport(event, targets, includePrivate);
                    close();
                    setNotice("参加者レポートを出力しました。", "success");
                  } catch {
                    setNotice("CSVを作成できませんでした。", "error");
                  }
                }}
              >
                CSVを保存（{targets.length}件）
              </button>
            </div>
          </>
        )}
      </section>
    </div>,
    document.body,
  );
}
