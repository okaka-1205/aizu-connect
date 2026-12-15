import { csvEscape, timestampMillis } from "../../lib/eventUtils";
import type {
  AizuEvent,
  EventApplication,
  NotificationItem,
} from "../../types/domain";
import { applicationStatusLabel } from "../shared/applicationStatus";

export function filterOrganizationEvents(
  events: AizuEvent[],
  search: string,
  status: "all" | AizuEvent["status"],
  sort: "date" | "newest",
) {
  const normalizedSearch = search.trim().toLowerCase();
  return [...events]
    .filter((event) => status === "all" || event.status === status)
    .filter((event) =>
      [event.title, event.location, event.organizationName]
        .join(" ")
        .toLowerCase()
        .includes(normalizedSearch),
    )
    .sort((left, right) =>
      sort === "newest"
        ? timestampMillis(right.createdAt) - timestampMillis(left.createdAt)
        : timestampMillis(left.startAt) - timestampMillis(right.startAt),
    );
}

export function filterOrganizationApplications(
  applications: EventApplication[],
  search: string,
  status: "all" | EventApplication["status"],
) {
  const normalizedSearch = search.trim().toLowerCase();
  return applications.filter(
    (application) =>
      (status === "all" || application.status === status) &&
      [
        application.studentName,
        application.participantMessage ?? "",
        application.accessibilityNeeds ?? "",
        application.organizerNote ?? "",
      ]
        .join(" ")
        .toLowerCase()
        .includes(normalizedSearch),
  );
}

export function summarizeApplicants(applications: EventApplication[]) {
  return {
    total: applications.length,
    pending: applications.filter((item) => item.status === "pending").length,
    waitlisted: applications.filter((item) => item.status === "waitlisted")
      .length,
    confirmed: applications.filter((item) => item.status === "confirmed")
      .length,
    attended: applications.filter((item) => item.status === "attended").length,
    absent: applications.filter((item) => item.status === "absent").length,
  };
}

export function countUnreadChats(notifications: NotificationItem[]) {
  const counts: Record<string, number> = {};
  notifications.forEach((notification) => {
    if (
      !notification.isRead &&
      notification.targetType === "chat" &&
      notification.targetId
    ) {
      counts[notification.targetId] = (counts[notification.targetId] ?? 0) + 1;
    }
  });
  return counts;
}

export function reportAnswers(value: string | boolean | undefined) {
  if (typeof value === "boolean") return value ? "はい" : "いいえ";
  return value ?? "";
}

export function participantReport(
  event: AizuEvent,
  applications: EventApplication[],
  includePrivate = false,
) {
  const questions = new Map(
    (event.applicationQuestions ?? []).map((question) => [question.id, question]),
  );
  // Unmatched historical columns have unknown sensitivity, so require opt-in.
  const privateIds = new Set<string>();
  const records = applications.map(application => {
    const answers = new Map<string, string>();
    for (const answer of application.answers ?? []) {
      const id = answer.questionId;
      if (!questions.has(id)) {
        questions.set(id, {
          id, label: answer.label, type: "text", required: false,
          containsSensitiveInfo: true,
        });
      }
      if (answer.containsSensitiveInfo || questions.get(id)?.label !== answer.label) {
        privateIds.add(id);
      }
      answers.set(id, reportAnswers(answer.value));
    }
    return { application, answers };
  });
  const columns = [...questions.values()].filter(question =>
    includePrivate || (!question.containsSensitiveInfo && !privateIds.has(question.id)),
  );
  const headers = [
    "イベント名", "開催日時", "定員", "申請数", "参加者名", "状態", "申請日時",
    "参加者メッセージ",
    ...columns.map(question => columns.some(
      item => item.id !== question.id && item.label === question.label,
    ) ? `${question.label}（${question.id}）` : question.label),
    ...(includePrivate ? ["必要な配慮", "緊急連絡先", "運営メモ"] : []),
  ];
  const summary = columns
    .filter(question => question.type === "select" || question.type === "checkbox")
    .map(question => {
      const options = question.type === "checkbox" ? ["はい", "いいえ"] : question.options ?? [];
      const counts = new Map(options.map(option => [option, 0]));
      let unanswered = 0;
      for (const record of records) {
        const value = record.answers.get(question.id);
        if (!value) unanswered += 1;
        else counts.set(value, (counts.get(value) ?? 0) + 1);
      }
      return {question, counts: [...counts], unanswered};
    });
  const rows = records.map(({application, answers}) => [
    event.title, event.startAtLabel, event.capacity, event.applicantCount,
    application.studentName, applicationStatusLabel(application.status),
    application.createdAt?.toDate?.().toLocaleString("ja-JP", {timeZone:"Asia/Tokyo"}) ?? "",
    application.participantMessage ?? "",
    ...columns.map(question => answers.get(question.id) ?? ""),
    ...(includePrivate ? [
      application.accessibilityNeeds ?? "",
      application.emergencyContact ?? "",
      application.organizerNote ?? "",
    ] : []),
  ]);
  return { headers, summary, rows };
}

export function downloadParticipantReport(
  event: AizuEvent,
  applications: EventApplication[],
  includePrivate = false,
) {
  const report = participantReport(event, applications, includePrivate);
  const rows = [report.headers, ...report.rows];
  const csv = rows
    .map((row) => row.map((value) => csvEscape(value)).join(","))
    .join("\n");
  const blob = new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${event.title}-参加者レポート.csv`;
  link.click();
  URL.revokeObjectURL(url);
}
