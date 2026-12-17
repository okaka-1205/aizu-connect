import { answerMatchesQuestion } from "../../lib/applicationForms";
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

// An event-local reference for matching the two organizer exports.
// Neither raw account IDs nor display names are used as the exported key.
export function registrationNumber(eventId: string, studentId: string) {
  let value = 14695981039346656037n;
  for (const byte of new TextEncoder().encode(JSON.stringify([eventId, studentId]))) {
    value = BigInt.asUintN(64, (value ^ BigInt(byte)) * 1099511628211n);
  }
  return "R-" + value.toString(36).toUpperCase().padStart(13, "0");
}

export function participantReport(
  event: AizuEvent,
  applications: EventApplication[],
  includePrivate = false,
) {
  const currentQuestions = new Map(
    (event.applicationQuestions ?? []).map((question) => [question.id, question]),
  );
  const columns = new Map(Array.from(currentQuestions, ([id, question]) => [
    id, { question, label: question.label, private: Boolean(question.containsSensitiveInfo) },
  ]));
  const records = applications.map((application) => {
    const answers = new Map<string, string>();
    const previous = new Set(application.historicalAnswers ?? []);
    for (const answer of [...previous, ...(application.answers ?? [])]) {
      const current = currentQuestions.get(answer.questionId);
      const matchesCurrent = !previous.has(answer) && current && answerMatchesQuestion(answer, current);
      const historical =
        !matchesCurrent || (answer.containsSensitiveInfo && !current?.containsSensitiveInfo);
      const key = historical
        ? JSON.stringify([answer.questionId, answer.label, answer.questionType, answer.questionOptions, !!answer.containsSensitiveInfo])
        : answer.questionId;
      if (!columns.has(key)) {
        columns.set(key, {
          question: {
            id: key,
            label: answer.label,
            type: answer.questionType ?? (typeof answer.value === "boolean" ? "checkbox" : current?.type === "select" ? "select" : "text"),
            options: answer.questionOptions,
            required: false,
          },
          label: answer.label + (!answer.questionType && current?.type === "select"
            ? "（旧回答・選択肢不明）" : "（変更前）"),
          private: true,
        });
      }
      answers.set(key, reportAnswers(answer.value));
    }
    return { application, answers };
  });
  const visible = [...columns].filter(([, column]) => includePrivate || !column.private);
  const fixed = [
    "イベント名", "開催日時", "定員", "申請数", "受付番号", "参加者名", "状態", "申請日時",
    "参加者メッセージ",
  ];
  const extra = ["必要な配慮", "緊急連絡先", "運営メモ"];
  const used = new Set([...fixed, ...extra]);
  const names = new Map(visible.map(([key, {label}]) => {
    let candidate = label;
    for (let index = 2; used.has(candidate); index++) candidate = label + "（" + index + "）";
    used.add(candidate);
    return [key, candidate];
  }));
  const headers = [...fixed, ...names.values(), ...(includePrivate ? extra : [])];
  const summary = visible
    .filter(([, { question }]) => question.type === "select" || question.type === "checkbox")
    .map(([key, { question }]) => {
      const label = names.get(key)!;
      const options = question.type === "checkbox" ? ["はい", "いいえ"] : question.options ?? [];
      const counts = new Map(options.map(option => [option, 0]));
      let unanswered = 0;
      let eligible = 0;
      for (const record of records) {
        if (!record.answers.has(key)) continue;
        eligible++;
        const value = record.answers.get(key);
        if (!value) unanswered += 1;
        else counts.set(value, (counts.get(value) ?? 0) + 1);
      }
      return {question: {...question, label}, counts: [...counts], eligible, unanswered};
    });
  const rows = records.map(({application, answers}) => [
    event.title, event.startAtLabel, event.capacity, event.applicantCount,
    registrationNumber(event.id, application.studentId),
    application.studentName, applicationStatusLabel(application.status),
    application.createdAt?.toDate?.().toLocaleString("ja-JP", {timeZone:"Asia/Tokyo"}) ?? "",
    application.participantMessage ?? "",
    ...visible.map(([key]) => answers.get(key) ?? ""),
    ...(includePrivate ? [
      application.accessibilityNeeds ?? "",
      application.emergencyContact ?? "",
      application.organizerNote ?? "",
    ] : []),
  ]);
  const uncertain = applications.some(a => (a.answers ?? []).some(answer =>
    !answer.questionType && currentQuestions.get(answer.questionId)?.type === "select"));
  return { headers, summary, rows, uncertain };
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
