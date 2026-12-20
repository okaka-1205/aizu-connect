import { ReadFeedback, type ReadPhase } from "../../components/ui/ReadFeedback";
import {
  CalendarDays,
  Check,
  CheckCircle2,
  Download,
  Eye,
  FileText,
  History,
  Link as LinkIcon,
  Loader2,
  MessageCircle,
  ShieldCheck,
  X,
} from "lucide-react";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BrandMark, SectionHeading } from "../../components/ui/AppPrimitives";
import { useDialogAccessibility } from "../../hooks/useDialogAccessibility";
import { getFirebaseErrorMessage } from "../../lib/appLogic";
import {
  downloadActivityPortfolioPdf,
  indexEventsById,
} from "../../lib/eventUtils";
import { ActivitySurvey, type SurveyDraft } from "./ActivitySurvey";
import type { Arrival } from "../../hooks/useEntry";
import type {
  ActivityRecord,
  AizuEvent,
  EventApplication,
  Tab,
} from "../../types/domain";
import { applicationStatusLabel } from "../shared/applicationStatus";
import { EventContactButton } from "../shared/EventContacts";
import { EventChange } from "./EventChange";
import { activitySchedule } from "../../lib/applicationForms";

export function ActivityTab(props: {
  applications: EventApplication[];
  arrival?: Arrival|null;
  onArrivalFocused?: (id: string) => void;
  activities: ActivityRecord[];
  userName: string;
  activityYear: number;
  activityByMonth: { month: number; count: number }[];
  events: AizuEvent[];
  onOpenEvent: (id: string) => void;
  setActiveTab: (tab: Tab) => void;
  onOpenMessages: (eventId: string) => void;
  onEditApplication?: (application: EventApplication) => void;
  onCancelApplication: (application: EventApplication) => void;
  onCheckIn: (application: EventApplication, code: string) => Promise<void>;
  hasMoreApplications?: boolean;
  applicationsPhase: ReadPhase;
  retryApplications: () => void;
  onLoadMoreApplications?: () => void;
  hasMoreActivities?: boolean;
  onLoadMoreActivities?: () => void;
}) {
  const [selectedCertificate, setSelectedCertificate] =
    useState<ActivityRecord | null>(null);
  const [checkInCodes, setCheckInCodes] = useState<Record<string, string>>({});
  const [checkingInId, setCheckingInId] = useState<string | null>(null);
  const [checkInError, setCheckInError] = useState("");
  const [checkInErrorId, setCheckInErrorId] = useState<string | null>(null);
  const [surveyDrafts,setSurveyDrafts]=useState<Record<string, SurveyDraft>>({});
  const focusedId=useRef("");
  const [activityView,setActivityView]=useState<"upcoming"|"history"|"records">("upcoming");
  const eventsById = useMemo(
    () => indexEventsById(props.events),
    [props.events],
  );
  const visibleApplications = useMemo(
    () =>
      props.applications.filter((application) => {
        const isUpcoming = ["pending", "waitlisted", "confirmed"].includes(
          application.status,
        );
        return activityView === "history" ? !isUpcoming : isUpcoming;
      }),
    [props.applications, activityView],
  );
  const arrival=props.arrival;
  const onArrivalFocused = useEffectEvent((id: string) => props.onArrivalFocused?.(id));
  useEffect(()=>{
    if (!arrival) {focusedId.current = ""; return;}
    if (focusedId.current === arrival.application.id) return;
    const {application,code}=arrival;
    const targetView=["pending","waitlisted","confirmed"].includes(application.status)?"upcoming":"history";
    if(activityView!==targetView){setActivityView(targetView);return;}
    if(code)setCheckInCodes(current=>({...current,[application.id]:code}));
    const frame=requestAnimationFrame(()=>{
      const row=document.getElementById("activity-"+application.id);
      if(!row)return;
      focusedId.current=application.id;
      row.scrollIntoView({block:"center"});
      const focusTarget = code ? row.querySelector<HTMLInputElement>(".student-check-in input") : null;
      (focusTarget ?? row).focus({preventScroll: true});
      onArrivalFocused(application.id);
    });
    return ()=>cancelAnimationFrame(frame);
  },[arrival,activityView]);
  const verifiedActivities = props.activities.filter(
    (activity) => activity.verificationStatus === "verified",
  );
  const uniqueOrganizations = new Set(
    verifiedActivities.map((activity) => activity.organizationName),
  ).size;
  const portfolioTakeaways = Array.from(
    new Set(verifiedActivities.flatMap((activity) => activity.takeaways ?? [])),
  ).slice(0, 5);
  return (
    <section className="tab-page activity-page">
      <div className="page-title">
        <div>
          <h1>参加履歴</h1>
        </div>
        <div className="activity-total">
          <strong>{props.applications.length || (props.applicationsPhase === "ready" ? 0 : "—")}</strong>
          <span>申請</span>
        </div>
      </div>
      <nav className="activity-view-tabs" aria-label="参加履歴の表示切り替え">
        <button
          className={activityView === "upcoming" ? "active" : ""}
          type="button"
          aria-pressed={activityView === "upcoming"}
          onClick={() => setActivityView("upcoming")}
        >
          参加予定
        </button>
        <button
          className={activityView === "history" ? "active" : ""}
          type="button"
          aria-pressed={activityView === "history"}
          onClick={() => setActivityView("history")}
        >
          参加履歴
        </button>
        <button
          className={activityView === "records" ? "active" : ""}
          type="button"
          aria-pressed={activityView === "records"}
          onClick={() => setActivityView("records")}
        >
          活動証明
        </button>
      </nav>
      <div hidden={activityView === "records"}>
        <SectionHeading
          className="activity-upcoming-heading"
          title={
            activityView === "history"
              ? "これまでの申請・参加"
              : "申請中・参加予定のイベント"
          }
          action="イベントを探す"
          onClick={() => props.setActiveTab("search")}
        />
        <ReadFeedback phase={props.applicationsPhase}
          loading={props.applications.length ? "申込状況を更新中です。" : "申込状況を読み込み中です。"}
          error="申込状況を取得できませんでした。"
          onRetry={props.retryApplications}
          empty={!visibleApplications.length ? (props.hasMoreApplications
            ? "読み込んだ範囲に該当する申込・参加はありません。"
            : activityView === "history" ? "これまでの申請・参加はありません。" : "まだ参加予定はありません。") : undefined}
        />
        <div className="application-list activity-upcoming-list">
          {!visibleApplications.length && props.applicationsPhase === "ready" ? (
            <div className="empty-inline">
              <CalendarDays size={26} />
              <button
                type="button"
                onClick={() => props.setActiveTab("search")}
              >
                イベントを探す
              </button>
            </div>
          ) : (
            visibleApplications.map((application) => {
              const relatedEvent = eventsById.get(application.eventId);
              const schedule = activitySchedule(application, relatedEvent);
              const eventDate = schedule.startAt?.toDate();
              const eventEndDate = schedule.endAt?.toDate();
              const canSubmitSurvey =
                eventEndDate !== undefined &&
                eventEndDate.getTime() <= Date.now();
              return (
                <div className="application-item" key={application.id} id={"activity-"+application.id} tabIndex={-1}>
                  <div className="date-block">
                    <strong>{eventDate?.getDate() ?? "--"}</strong>
                    <span>
                      {eventDate ? `${eventDate.getMonth() + 1}月` : "予定"}
                    </span>
                  </div>
                  <div className="application-copy">
                      <strong>{schedule.title}</strong>
                    <span>{application.organizationName}</span>
                    {application.status === "waitlisted" &&
                      application.waitlistPosition && (
                        <small>
                          キャンセル待ち {application.waitlistPosition}番目
                        </small>
                      )}
                    {application.status === "cancelled" &&
                      application.cancellationReason && (
                        <small>{application.cancellationReason}</small>
                      )}
                    <div className="application-quick-actions">
                      {props.onEditApplication && ["pending","waitlisted","confirmed"].includes(application.status) && (
                        <button type="button" onClick={()=>props.onEditApplication?.(application)}>回答の確認・訂正</button>
                      )}
                      {(relatedEvent || ["pending", "waitlisted", "confirmed", "attended"].includes(application.status)) && (
                        <button
                          type="button"
                          onClick={() => props.onOpenEvent(application.eventId)}
                        >
                          <Eye size={13} />
                          詳細を見る
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          props.onOpenMessages(application.eventId)
                        }
                      >
                        <MessageCircle size={13} />
                        連絡を見る
                      </button>
                      {["pending","waitlisted","confirmed","attended"].includes(application.status)&&<EventContactButton eventId={application.eventId} label="お知らせ・個別相談"/>}
                    </div>
                    <EventChange application={application} startAt={schedule.startAt} />
                    {application.status === "confirmed" && (
                      <form
                        className="student-check-in"
                        noValidate
                        onSubmit={(submitEvent) => {
                          submitEvent.preventDefault();
                          const code = checkInCodes[application.id] ?? "";
                          if (!/^\d{6}$/.test(code)) {
                            setCheckInError(
                              "6桁の受付コードを入力してください。",
                            );
                            setCheckInErrorId(application.id);
                            const input = submitEvent.currentTarget.querySelector("input");
                            input?.focus({ preventScroll: true });
                            input?.scrollIntoView({ block: "center" });
                            return;
                          }
                          setCheckingInId(application.id);
                          setCheckInError("");
                          setCheckInErrorId(null);
                          void props
                            .onCheckIn(application, code)
                            .then(() => setActivityView("history"))
                            .catch((error) => {
                              setCheckInError(getFirebaseErrorMessage(error));
                              setCheckInErrorId(application.id);
                            })
                            .finally(() => setCheckingInId(null));
                        }}
                      >
                        <label className="check-in-code-field">
                          <span>当日の6桁受付コード</span>
                          <input
                            aria-label={`${application.eventTitle}の受付コード`}
                            aria-invalid={
                              checkInErrorId === application.id &&
                              Boolean(checkInError)
                            }
                            aria-describedby={
                              checkInErrorId === application.id && checkInError
                                ? `check-in-error-${application.id}`
                                : undefined
                            }
                            inputMode="numeric"
                            enterKeyHint="go"
                            autoComplete="off"
                            disabled={checkingInId === application.id}
                            pattern="[0-9]{6}"
                            maxLength={6}
                            value={checkInCodes[application.id] ?? ""}
                            onChange={(changeEvent) =>
                              setCheckInCodes((current) => ({
                                ...current,
                                [application.id]:
                                  changeEvent.target.value.normalize("NFKC").replace(/\D/g, ""),
                              }))
                            }
                          />
                        </label>
                        <button
                          type="submit"
                          disabled={checkingInId === application.id}
                        >
                          {checkingInId === application.id ? (
                            <Loader2 size={13} className="spin" />
                          ) : (
                            <Check size={13} />
                          )}
                          受付する
                        </button>
                        {checkInError && checkInErrorId === application.id && (
                          <p
                            className="inline-error"
                            role="alert"
                            id={`check-in-error-${application.id}`}
                          >
                            {checkInError}
                          </p>
                        )}
                      </form>
                    )}
                    {application.status === "attended" && canSubmitSurvey && (
                      <ActivitySurvey application={application} draft={surveyDrafts[application.id]} onChange={draft=>setSurveyDrafts(current=>({...current,[application.id]:draft}))}/>
                    )}
                  </div>
                  {application.status === "pending" && <small className="application-next-step">
                    主催者の確認をお待ちください。結果は通知でお知らせします。
                  </small>}
                  {application.status === "waitlisted" && <small className="application-next-step">
                    空きが出たら通知します。申請をやり直す必要はありません。
                  </small>}
                  {application.status === "confirmed" && <small className="application-next-step">
                    開催案内はイベント詳細から確認できます。
                  </small>}
                  <span className="status-chip">
                    {applicationStatusLabel(application.status)}
                  </span>
                  {["pending", "waitlisted", "confirmed"].includes(
                    application.status,
                  ) && (
                    <button
                      className="text-button application-cancel"
                      type="button"
                      onClick={() => props.onCancelApplication(application)}
                    >
                      キャンセル
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>
        {props.hasMoreApplications && (
          <button
            className="secondary-action"
            type="button"
            onClick={props.onLoadMoreApplications}
            disabled={props.applicationsPhase !== "ready"}
          >
            <History size={15} />
            過去の申請をさらに50件読み込む
          </button>
        )}
      </div>
      <div hidden={activityView !== "records"}>
        <div className="activity-card activity-overview">
          <div className="activity-card-head">
            <div>
              <p className="eyebrow">年間記録</p>
              <h3>{props.activityYear}年</h3>
            </div>
            <CalendarDays size={20} />
          </div>
          <div className="portfolio-summary">
            <span>
              <strong>{verifiedActivities.length}</strong>
              <small>証明済み活動</small>
            </span>
            <span>
              <strong>{uniqueOrganizations}</strong>
              <small>つながった主催</small>
            </span>
            <span>
              <strong>{portfolioTakeaways.length}</strong>
              <small>経験タグ</small>
            </span>
          </div>
          {portfolioTakeaways.length > 0 && (
            <div className="portfolio-tags">
              {portfolioTakeaways.map((takeaway) => (
                <span key={takeaway}>{takeaway}</span>
              ))}
            </div>
          )}
          <div className="month-grid">
            {props.activityByMonth.map((item) => (
              <div
                className={`month-cell level-${Math.min(item.count, 3)}`}
                key={item.month}
              >
                <span>{item.month}月</span>
                <strong>{item.count}</strong>
              </div>
            ))}
          </div>
          <div className="legend">
            <span>
              <i className="level-0" /> 参加なし
            </span>
            <span>
              <i className="level-1" /> 1件
            </span>
            <span>
              <i className="level-2" /> 2件
            </span>
            <span>
              <i className="level-3" /> 3件以上
            </span>
          </div>
        </div>
        <button
          className="secondary-action"
          type="button"
          disabled={verifiedActivities.length === 0}
          onClick={() =>
            void downloadActivityPortfolioPdf(
              props.userName,
              verifiedActivities,
            )
          }
        >
          <FileText size={15} />
          活動実績をPDFで保存
        </button>
        {props.hasMoreActivities && (
          <button
            className="secondary-action"
            type="button"
            onClick={props.onLoadMoreActivities}
          >
            <History size={15} />
            過去の活動実績をさらに50件読み込む
          </button>
        )}
        <SectionHeading
          className="activity-completed-heading"
          title="イベントごとの活動証明"
        />
        <div className="activity-history activity-completed-list">
          {props.activities.length === 0 ? (
            <div className="empty-inline">
              <History size={24} />
              <p>出席確認された活動がここに表示されます。</p>
            </div>
          ) : (
            props.activities.map((activity) => (
              <article className="activity-history-item" key={activity.id}>
                <div className="activity-history-icon">
                  <CheckCircle2 size={18} />
                </div>
                <div>
                  <strong>{activity.title}</strong>
                  <span>{activity.organizationName}</span>
                  <small>
                    {activity.activityYear}年{activity.activityMonth}月 ·{" "}
                    {activity.verificationStatus === "verified"
                      ? "主催者確認済み"
                      : "無効"}
                  </small>
                  <div className="certificate-card">
                    <span className="certificate-id">
                      <ShieldCheck size={14} />
                      <b>活動証明</b>
                      <code>{activity.certificateId ?? activity.id}</code>
                    </span>
                    <small>{activity.participantRole ?? "参加者"}</small>
                  </div>
                  <button
                    className="certificate-open-button"
                    type="button"
                    onClick={() => setSelectedCertificate(activity)}
                  >
                    <FileText size={14} />
                    証明書を表示・共有
                  </button>
                  {activity.takeaways && activity.takeaways.length > 0 && (
                    <div className="activity-takeaways">
                      {activity.takeaways.slice(0, 3).map((takeaway) => (
                        <span key={takeaway}>{takeaway}</span>
                      ))}
                    </div>
                  )}
                </div>
              </article>
            ))
          )}
        </div>
      </div>
      {selectedCertificate && (
        <CertificateDialog
          activity={selectedCertificate}
          userName={props.userName}
          onClose={() => setSelectedCertificate(null)}
        />
      )}
    </section>
  );
}

function CertificateDialog({
  activity,
  userName,
  onClose,
}: {
  activity: ActivityRecord;
  userName: string;
  onClose: () => void;
}) {
  const [shareNotice, setShareNotice] = useState("");
  const dialogRef = useDialogAccessibility<HTMLElement>(onClose, () => {
    const activeTabButton = document.querySelector<HTMLElement>(
      '.bottom-nav [aria-current="page"]',
    );
    return activeTabButton ?? document.getElementById("student-main");
  });
  const shareText = `${userName}さんは「${activity.title}」に参加しました。活動証明: ${activity.certificateId ?? activity.id}`;
  const shareCertificate = async () => {
    if (navigator.share) {
      await navigator.share({
        title: "Aizu Connect 活動証明",
        text: shareText,
      });
      return;
    }
    await navigator.clipboard.writeText(shareText);
    setShareNotice("共有用テキストをコピーしました。");
  };
  return createPortal(
    <div
      className="image-review-backdrop"
      role="presentation"
      onClick={onClose}
    >
      <section
        ref={dialogRef}
        className="certificate-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="certificate-title"
        tabIndex={-1}
        onClick={(clickEvent) => clickEvent.stopPropagation()}
      >
        <div className="image-review-head no-print">
          <div>
            <p className="eyebrow">活動の記録</p>
            <h2 id="certificate-title">活動証明書</h2>
          </div>
          <button
            className="icon-button"
            type="button"
            title="閉じる"
            data-dialog-initial-focus
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </div>
        <div className="certificate-sheet">
          <BrandMark />
          <p>Aizu Connect 活動証明</p>
          <h3>活動証明書</h3>
          <strong>{userName} 様</strong>
          <p>
            下記の活動へ参加し、主催者による出席確認が完了したことを証明します。
          </p>
          <dl>
            <div>
              <dt>活動名</dt>
              <dd>{activity.title}</dd>
            </div>
            <div>
              <dt>主催</dt>
              <dd>{activity.organizationName}</dd>
            </div>
            <div>
              <dt>参加年月</dt>
              <dd>
                {activity.activityYear}年{activity.activityMonth}月
              </dd>
            </div>
            <div>
              <dt>証明番号</dt>
              <dd>{activity.certificateId ?? activity.id}</dd>
            </div>
          </dl>
          {(activity.takeaways ?? []).length > 0 && (
            <div className="certificate-skills">
              {(activity.takeaways ?? []).map((takeaway) => (
                <span key={takeaway}>{takeaway}</span>
              ))}
            </div>
          )}
          <small>発行: Aizu Connect / 主催者確認済み</small>
        </div>
        {shareNotice && (
          <div
            className="form-message no-print"
            role="status"
            aria-live="polite"
          >
            {shareNotice}
          </div>
        )}
        <div className="image-review-actions no-print">
          <button
            className="secondary-action"
            type="button"
            onClick={() => void shareCertificate()}
          >
            <LinkIcon size={16} />
            共有
          </button>
          <button
            className="primary-action"
            type="button"
            onClick={() => window.print()}
          >
            <Download size={16} />
            PDFとして印刷
          </button>
        </div>
      </section>
    </div>,
    document.body,
  );
}
