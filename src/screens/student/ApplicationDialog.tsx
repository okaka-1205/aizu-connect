import { useDeadline } from "../../hooks/useDeadline";
import {
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  History,
  Loader2,
  MapPin,
  UsersRound,
  X,
} from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { answerLabel, answerMatchesQuestion, applicationClosed, applicationDeadlineLabel, isSimpleApplication } from "../../lib/applicationForms";
import "../../styles/application-forms.css";
import { createPortal } from "react-dom";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Field } from "../../components/Field";
import { useStudentDialogViewport } from "../../hooks/useStudentDialogViewport";
import { useDialogAccessibility } from "../../hooks/useDialogAccessibility";
import type {
  AizuEvent,
  ApplicationAnswer,
  ApplicationDetails,
  EventApplication,
} from "../../types/domain";

export function ApplicationDialog({
  event,
  applicantName,
  isSubmitting,
  onClose,
  onSubmit,
  editing,
  error,
}: {
  event: AizuEvent;
  applicantName?: string;
  isSubmitting: boolean;
  editing?: EventApplication;
  error: string;
  onClose: () => void;
  onSubmit: (details: ApplicationDetails) => void;
}) {
  const backdrop = useStudentDialogViewport();
  const [stepError, setStepError] = useState("");
  const [applicationStep, setApplicationStep] = useState<1 | 2 | 3>(1);
  const [participantMessage, setParticipantMessage] = useState(editing?.participantMessage ?? "");
  const [accessibilityNeeds, setAccessibilityNeeds] = useState(editing?.accessibilityNeeds ?? "");
  const [emergencyContact, setEmergencyContact] = useState(editing?.emergencyContact ?? "");
  const [consentAccepted, setConsentAccepted] = useState(false);
  const [sensitiveInfoConsent, setSensitiveInfoConsent] = useState(false);
  const [customAnswers, setCustomAnswers] = useState<
    Record<string, string | boolean>
  >(() => Object.fromEntries((editing?.answers ?? [])
    .filter((answer) => (event.applicationQuestions ?? [])
      .some((question) => answerMatchesQuestion(answer, question)))
    .map((answer) => [answer.questionId, answer.value])));
  const [reviewedRevision, setReviewedRevision] = useState(event.revision ?? 0);
  const [reviewedQuestions, setReviewedQuestions] = useState(event.applicationQuestions ?? []);
  const simple = isSimpleApplication(event);
  const hasQuestions = (event.applicationQuestions?.length ?? 0) > 0;
  const steps: (1 | 2 | 3)[] = hasQuestions ? [1, 2, 3] : [1, 3];
  const stepIndex = steps.indexOf(applicationStep);
  const closed = useDeadline(Math.min(event.startAt?.toMillis() ?? Infinity,
    event.applicationDeadline?.toMillis() ?? Infinity)) || applicationClosed(event);
  const changed = reviewedRevision !== (event.revision ?? 0);
  const reviewChanges = () => {
    setConsentAccepted(false);
    setSensitiveInfoConsent(false);
    setEmergencyContactAuthorityConfirmed(false);
    setCustomAnswers((answers) => {
      const next: Record<string, string | boolean> = {};
      for (const oldQuestion of reviewedQuestions) {
        const value = answers[oldQuestion.id];
        const question = (event.applicationQuestions ?? []).find((item) => item.id === oldQuestion.id);
        if (question && value !== undefined &&
          (!oldQuestion.containsSensitiveInfo || question.containsSensitiveInfo ||
            editing?.answers?.some(answer => answer.questionId === question.id &&
              answer.containsSensitiveInfo && answer.value === value)) && answerMatchesQuestion({
          questionId: oldQuestion.id,
          label: oldQuestion.label,
          containsSensitiveInfo: oldQuestion.containsSensitiveInfo,
          questionType: oldQuestion.type,
          questionOptions: oldQuestion.options,
          value,
        }, question)) {
          next[question.id] = value;
        }
      }
      return next;
    });
    setReviewedQuestions(event.applicationQuestions ?? []);
    setReviewedRevision(event.revision ?? 0);
    setApplicationStep(1);
  };
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [
    emergencyContactAuthorityConfirmed,
    setEmergencyContactAuthorityConfirmed,
  ] = useState(false);
  const isWaitlist = editing ? editing.status === "waitlisted" :
    Number(event.applicantCount ?? 0) >= Number(event.capacity ?? 0);
  const hasSensitiveQuestionAnswer = (event.applicationQuestions ?? []).some(
    (question) => {
      const value = customAnswers[question.id];
      if (!question.containsSensitiveInfo &&
        ![...(editing?.answers ?? []), ...(editing?.historicalAnswers ?? [])].some(old =>
          old.containsSensitiveInfo && old.questionId === question.id && old.value === (typeof value === "string" ? value.trim() : value))) return false;
      return typeof value === "string"
        ? value.trim().length > 0
        : typeof value === "boolean";
    },
  );
  const requiresSensitiveInfoConsent =
    accessibilityNeeds.trim().length > 0 || hasSensitiveQuestionAnswer;
  const [initial] = useState({participantMessage, accessibilityNeeds, emergencyContact, customAnswers});
  const hasEnteredDetails = participantMessage !== initial.participantMessage ||
    accessibilityNeeds !== initial.accessibilityNeeds || emergencyContact !== initial.emergencyContact ||
    [...new Set([...Object.keys(initial.customAnswers), ...Object.keys(customAnswers)])]
      .some(id => (customAnswers[id] ?? "") !== (initial.customAnswers[id] ?? ""));
  const requestClose = () => {
    if (isSubmitting) return;
    if (hasEnteredDetails) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  };
  const dialogRef = useDialogAccessibility<HTMLFormElement>(
    requestClose,
    () =>
      Array.from(document.querySelectorAll<HTMLElement>("button")).find(
        (element) =>
          element.getAttribute("aria-label") === `${event.title}の詳細を見る`,
      ) ?? null,
  );
  const focusedStep = useRef(applicationStep);
  useLayoutEffect(() => {
    if (focusedStep.current === applicationStep) return;
    focusedStep.current = applicationStep;
    const dialog = dialogRef.current;
    dialog?.scrollTo({ top: 0 });
    dialog?.querySelector<HTMLElement>(`[data-application-step="${applicationStep}"]`)
      ?.focus({ preventScroll: true });
  }, [applicationStep, dialogRef]);

  const moveToStep = (step: 1 | 2 | 3) => {
    if (steps.indexOf(step) > stepIndex + 1 || step === applicationStep || isSubmitting) return;
    if (step > applicationStep) {
      const section = dialogRef.current?.querySelector<HTMLElement>(
        `[data-application-step="${applicationStep}"]`,
      );
      const invalid = section?.querySelector<
        HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
      >("input:invalid, textarea:invalid, select:invalid");
      if (invalid) {
        setStepError("未入力の項目を確認してください。");
        invalid.focus({ preventScroll: true });
        invalid.scrollIntoView({ block: "center" });
        invalid.reportValidity();
        return;
      }
    }
    setStepError("");
    setApplicationStep(step);
  };

  const contactFields = (<>
            <Field label="配慮してほしいこと（任意）">
              <textarea
                maxLength={500}
                value={accessibilityNeeds}
                placeholder="移動、聴覚、食事など必要な配慮"
                onChange={(changeEvent) =>
                  setAccessibilityNeeds(changeEvent.target.value)
                }
              />
            </Field>
            <Field label="緊急時の連絡先（任意・主催者のみ閲覧）">
              <input
                maxLength={200}
                value={emergencyContact}
                placeholder="電話番号または連絡方法"
                onChange={(changeEvent) =>
                  setEmergencyContact(changeEvent.target.value)
                }
              />
            </Field>
</>);
  const messageField = (            <Field label="主催者へのメッセージ（任意）">
              <textarea
                maxLength={500}
                value={participantMessage}
                placeholder="参加したい理由や事前に伝えたいこと"
                onChange={(changeEvent) =>
                  setParticipantMessage(changeEvent.target.value)
                }
              />
            </Field>
);
  return createPortal(
    <>
      <div
        ref={backdrop}
        className="report-backdrop student-task-backdrop"
        role="presentation"
        onClick={requestClose}
      >
        <form
          ref={dialogRef}
          className="application-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="application-dialog-title"
          tabIndex={-1}
          noValidate
          onChange={() => { if (stepError) setStepError(""); }}
          onClick={(clickEvent) => clickEvent.stopPropagation()}
          onSubmit={(submitEvent) => {
            submitEvent.preventDefault();
            if (closed || changed || isSubmitting) return;
            if (!simple && applicationStep !== 3) {
              moveToStep(steps[stepIndex + 1] ?? 3);
              return;
            }
            if (
              !consentAccepted ||
              (requiresSensitiveInfoConsent && !sensitiveInfoConsent) ||
              (emergencyContact.trim() && !emergencyContactAuthorityConfirmed)
            )
              return;
            onSubmit({
              participantMessage: participantMessage.trim().slice(0, 500),
              accessibilityNeeds: accessibilityNeeds.trim().slice(0, 500),
              emergencyContact: emergencyContact.trim().slice(0, 200),
              consentAccepted,
              sensitiveInfoConsent,
              emergencyContactAuthorityConfirmed,
              answers: (event.applicationQuestions ?? []).map(
                (question): ApplicationAnswer => ({
                  questionId: question.id,
                  label: question.label,
                  value: customAnswers[question.id] ?? "",
                }),
              ),
            });
          }}
        >
          <div className="report-dialog-head application-dialog-head">
            <div>
              <h2 id="application-dialog-title">
                {editing ? "回答の確認・訂正" : isWaitlist ? "キャンセル待ちに登録" : "参加申請"}
              </h2>
            </div>
            <button
              className="icon-button"
              type="button"
              title="閉じる"
              aria-label="参加申請を閉じる"
              data-dialog-initial-focus
              onClick={requestClose}
            >
              <X size={17} />
            </button>
          </div>

          {editing?.answers?.some(a => !(event.applicationQuestions ?? []).some(q => answerMatchesQuestion(a,q))) &&
            <p className="application-policy">変更・削除された設問や以前の選択肢を確認できない回答は自動入力しません。旧回答は変更前の記録として主催者が確認できます。現在の設問に改めて回答してください。</p>}
          {changed && <div role="alert" className="application-policy">募集内容が変更されました。最新の設問と回答をご確認ください。<button type="button" onClick={reviewChanges}>最新の募集を確認する</button></div>}
          {!simple && <nav className="application-progress" aria-label="参加申請の手順">
            {steps.map((step, index) => (
              <button
                key={step}
                type="button"
                className={
                  applicationStep === step
                    ? "active"
                    : applicationStep > step
                      ? "complete"
                      : ""
                }
                aria-current={applicationStep === step ? "step" : undefined}
                disabled={isSubmitting} onClick={() => moveToStep(step)}
              >
                <span>{index + 1}</span>
                {step === 1 ? "内容" : step === 2 ? "回答" : "確認"}
              </button>
            ))}
          </nav>}

          {isSubmitting && <p role="status">送信結果を確認中です。</p>}
          <fieldset disabled={isSubmitting} style={{display:"contents"}}>
          <section data-application-step="1" aria-label="募集内容" tabIndex={-1} hidden={!simple && applicationStep !== 1}>
            <div className="application-event-summary">
              <strong>{event.title}</strong>
              {!!applicantName && <span>{applicantName} のプロフィールで申請します。</span>}
              <span>
                <CalendarDays size={14} />
                {event.startAtLabel}
                {event.endAtLabel ? ` - ${event.endAtLabel}` : ""}
              </span>
              <span>
                <MapPin size={14} />
                {event.meetingPoint || event.location}
              </span>
              <span>
                <UsersRound size={14} />
                {editing ? "回答の訂正で参加状態や待機順は変わりません。" : isWaitlist
                  ? "現在満員です。空きが出た場合に通知します。"
                  : `残り${Math.max(event.capacity - event.applicantCount, 0)}名`}
              </span>
            </div>
            <div className="application-policy">
              <strong>申込・訂正締切　{applicationDeadlineLabel(event)}</strong>
              <p>締切後も申込と繰り上げは有効です。辞退はキャンセル期限まで受け付けます。</p>
              <strong>キャンセルについて</strong>
              <p>
                {event.cancellationPolicy ||
                  "参加できなくなった場合は、活動ページから早めにキャンセルしてください。"}
              </p>
            </div>
            {event.feeType === "有料" && (
              <div className="application-policy">
                <strong>有料イベントの最終確認</strong>
                <p>
                  参加費 {Number(event.feeAmount ?? 0).toLocaleString("ja-JP")}
                  円（税込） ／追加費用 {event.additionalFees || "なし"}
                </p>
                <p>販売・役務提供事業者：{event.commercialSellerName}</p>
                <p>運営責任者：{event.commercialResponsiblePerson}</p>
                <p>所在地：{event.commercialSellerAddress}</p>
                <p>電話番号：{event.commercialSellerPhone}</p>
                <p>支払方法：{event.paymentMethod}</p>
                <p>支払時期：{event.paymentTiming}</p>
                <p>
                  提供時期：{event.startAtLabel}
                  {event.endAtLabel ? ` - ${event.endAtLabel}` : ""}
                </p>
                <p>申込期限：{applicationDeadlineLabel(event)}（満員時はキャンセル待ち）</p>
                <p>
                  キャンセル・返金条件：
                  {event.cancellationPolicy || "主催者へご確認ください。"}
                </p>
                <p>
                  主催者が申請を承認した時点で、主催者との参加契約が成立します。
                </p>
              </div>
            )}
            {!simple && hasQuestions && messageField}
            {!simple && !hasQuestions && (
              <details className="application-optional" open={editing ? true : undefined}>
                <summary>メッセージ・配慮事項・緊急連絡先（任意）</summary>
                {messageField}
                {contactFields}
              </details>
            )}
          </section>

          {(simple || hasQuestions) && <section data-application-step="2" aria-label="追加設問" tabIndex={-1} hidden={!simple && applicationStep !== 2}>
            {(event.applicationQuestions ?? []).map((question) => (
              <Field key={question.id} label={question.label}>
                {question.type === "textarea" ? (
                  <textarea
                    required={question.required}
                    maxLength={1000}
                    value={String(customAnswers[question.id] ?? "")}
                    onChange={(changeEvent) =>
                      setCustomAnswers((current) => ({
                        ...current,
                        [question.id]: changeEvent.target.value,
                      }))
                    }
                  />
                ) : question.type === "select" ? (
                  <select
                    required={question.required}
                    value={String(customAnswers[question.id] ?? "")}
                    onChange={(changeEvent) =>
                      setCustomAnswers((current) => ({
                        ...current,
                        [question.id]: changeEvent.target.value,
                      }))
                    }
                  >
                    <option value="">選択してください</option>
                    {(question.options ?? []).map((option) => (
                      <option key={option}>{option}</option>
                    ))}
                  </select>
                ) : question.type === "checkbox" ? (
                  <label className="application-check-row">
                    <input
                      type="checkbox"
                      required={question.required}
                      checked={Boolean(customAnswers[question.id])}
                      onChange={(changeEvent) =>
                        setCustomAnswers((current) => ({
                          ...current,
                          [question.id]: changeEvent.target.checked,
                        }))
                      }
                    />
                    確認しました
                  </label>
                ) : (
                  <input
                    required={question.required}
                    maxLength={1000}
                    value={String(customAnswers[question.id] ?? "")}
                    onChange={(changeEvent) =>
                      setCustomAnswers((current) => ({
                        ...current,
                        [question.id]: changeEvent.target.value,
                      }))
                    }
                  />
                )}
              </Field>
            ))}
            {simple ? <details className="application-optional" open={editing ? true : undefined}>
            <summary>メッセージ・配慮事項・緊急連絡先（任意）</summary>
            {messageField}
              {contactFields}
            </details> : <>              {contactFields}
</>}
          </section>}

          <section data-application-step="3" aria-label="送信前の確認" tabIndex={-1} hidden={!simple && applicationStep !== 3}>
            {!simple && <div className="application-review-summary">
              <strong>送信前の確認</strong>
              <span>イベント：{event.title}</span>
              {event.feeType === "有料" && <span>
                参加費：{Number(event.feeAmount ?? 0).toLocaleString("ja-JP")}円（税込）
                ／追加費用：{event.additionalFees || "なし"}
              </span>}
              <span>
                主催者へのメッセージ：{participantMessage.trim() || "なし"}
              </span>
              <span>配慮事項：{accessibilityNeeds.trim() || "なし"}</span>
              <span>緊急連絡先：{emergencyContact.trim() || "なし"}</span>
              {(event.applicationQuestions ?? []).map(question=><span key={question.id}>{question.label}：{answerLabel(customAnswers[question.id])}</span>)}
            </div>}
            {requiresSensitiveInfoConsent && (
              <label className="application-consent">
                <input
                  required
                  type="checkbox"
                  checked={sensitiveInfoConsent}
                  onChange={(changeEvent) =>
                    setSensitiveInfoConsent(changeEvent.target.checked)
                  }
                />
                <span>
                  配慮事項または要配慮情報を含む回答について、健康・障害等の要配慮個人情報の取得と
                  {event.organizationName}への提供に同意します
                </span>
              </label>
            )}
            {emergencyContact.trim() && (
              <label className="application-consent">
                <input
                  required
                  type="checkbox"
                  checked={emergencyContactAuthorityConfirmed}
                  onChange={(changeEvent) =>
                    setEmergencyContactAuthorityConfirmed(
                      changeEvent.target.checked,
                    )
                  }
                />
                <span>
                  本人以外の連絡先の場合、その方へ利用目的と主催者への提供を知らせ、適法に提供できることを確認しました
                </span>
              </label>
            )}
            <label className="application-consent">
              <input
                required
                type="checkbox"
                checked={consentAccepted}
                onChange={(changeEvent) =>
                  setConsentAccepted(changeEvent.target.checked)
                }
              />
              <span>
                表示名、プロフィール画像、申請内容、配慮事項、緊急連絡先、参加・出欠情報を
                {event.organizationName}
                へイベント運営のため提供することに同意します
              </span>
            </label>
          </section>

          </fieldset>
          {closed && <p className="form-hint-error" role="status">申込・訂正の受付を終了しました。</p>}
          {error && <p className="form-hint-error" role="alert">{error}</p>}
          <div className="report-dialog-actions application-dialog-actions">
            {stepError && <p className="form-hint-error application-step-error" role="alert">{stepError}</p>}
            {applicationStep === 1 ? (
              <button
                className="text-button"
                type="button"
                onClick={requestClose}
              >
                キャンセル
              </button>
            ) : (
              <button
                className="text-button"
                type="button"
                disabled={isSubmitting} onClick={() => moveToStep(steps[stepIndex - 1] ?? 1)}
              >
                <ChevronLeft size={16} />
                戻る
              </button>
            )}
            {!simple && applicationStep < 3 ? (
              <button
                className="primary-action"
                type="button"
                disabled={isSubmitting} onClick={() => moveToStep(steps[stepIndex + 1] ?? 3)}
              >
                次へ
                <ChevronRight size={16} />
              </button>
            ) : (
              <button
                className="primary-action"
                type="submit"
                disabled={
                  isSubmitting || closed || changed ||
                  !consentAccepted ||
                  Boolean(
                    requiresSensitiveInfoConsent && !sensitiveInfoConsent,
                  ) ||
                  Boolean(
                    emergencyContact.trim() &&
                    !emergencyContactAuthorityConfirmed,
                  )
                }
              >
                {isSubmitting ? (
                  <Loader2 size={16} className="spin" />
                ) : isWaitlist ? (
                  <History size={16} />
                ) : (
                  <Check size={16} />
                )}
                {editing ? "訂正を保存" : isWaitlist ? "キャンセル待ちに登録" : "参加申請を送信"}
              </button>
            )}
          </div>
        </form>
      </div>
      {confirmDiscard && (
        <ConfirmDialog
          title="入力内容を破棄しますか？"
          description="入力した参加申請の内容は保存されません。"
          confirmLabel="破棄して閉じる"
          danger
          onClose={() => setConfirmDiscard(false)}
          onConfirm={onClose}
        />
      )}
    </>,
    document.body,
  );
}
