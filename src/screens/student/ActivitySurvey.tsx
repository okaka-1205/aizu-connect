import { useEffect, useRef, useState } from "react";
import { getFirebaseErrorMessage } from "../../lib/appLogic";
import {
  loadOwnSurvey,
  saveEventSurvey,
} from "../../repositories/engagementRepository";
import type { EventApplication } from "../../types/domain";

export type SurveyDraft = {
  rating: number;
  comment: string;
  recommend: boolean;
};

export function ActivitySurvey({
  application,
  draft,
  onChange,
}: {
  application: EventApplication;
  draft?: SurveyDraft;
  onChange: (draft: SurveyDraft) => void;
}) {
  const { eventId, studentId, eventTitle } = application;
  const [saved, setSaved] = useState<SurveyDraft | null>();
  const [attempt, retry] = useState(0);
  const [readError, setReadError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const submitting = useRef(false);
  useEffect(() => {
    let active = true;
    void loadOwnSurvey(studentId, eventId)
      .then((value) => {
        if (active) setSaved(value);
      })
      .catch(() => {
        if (active) setReadError(true);
      });
    return () => {
      active = false;
    };
  }, [studentId, eventId, attempt]);
  if (readError)
    return (
      <div className="event-survey-form">
        <p role="alert">回答状況を確認できませんでした。</p>
        <button
          type="button"
          onClick={() => {
            setReadError(false);
            retry((n) => n + 1);
          }}
        >
          回答を再取得
        </button>
      </div>
    );
  if (saved === undefined)
    return <small role="status">回答状況を確認中です</small>;
  const data = saved ?? draft ?? { rating: 5, comment: "", recommend: true };
  const locked = saving || !!saved;
  const submit = async () => {
    if (locked || submitting.current) return;
    submitting.current = true;
    setSaving(true);
    setError("");
    try {
      await saveEventSurvey(
        studentId,
        eventId,
        data.rating,
        data.comment,
        data.recommend,
      );
      setSaved(data);
    } catch (e) {
      setError(getFirebaseErrorMessage(e));
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  };
  return (
    <div className="event-survey-form">
      <strong>開催後アンケート</strong>
      <select
        aria-label={eventTitle + "の満足度"}
        disabled={locked}
        value={data.rating}
        onChange={(e) => onChange({ ...data, rating: Number(e.target.value) })}
      >
        {[5, 4, 3, 2, 1].map((rating) => (
          <option key={rating} value={rating}>
            満足度 {rating}
          </option>
        ))}
      </select>
      <textarea
        aria-label={eventTitle + "の感想"}
        disabled={locked}
        maxLength={1000}
        placeholder="感想や改善してほしい点"
        value={data.comment}
        onChange={(e) => onChange({ ...data, comment: e.target.value })}
      />
      <label>
        <input
          type="checkbox"
          disabled={locked}
          checked={data.recommend}
          onChange={(e) => onChange({ ...data, recommend: e.target.checked })}
        />
        友人にもおすすめしたい
      </label>
      <button type="button" disabled={locked} onClick={() => void submit()}>
        {saving ? "送信中…" : saved ? "回答済み" : "アンケートを送信"}
      </button>
      {error && (
        <small className="inline-error" role="alert">
          {error}
        </small>
      )}
      {saved && <small role="status">アンケートを送信しました。</small>}
    </div>
  );
}
