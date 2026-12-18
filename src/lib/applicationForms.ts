import { toDateTimeInput } from "./appLogic";
import type { AizuEvent, ApplicationAnswer, ApplicationQuestion, EventApplication } from "../types/domain";

export function activitySchedule(application: EventApplication, event?: AizuEvent) {
  if (event && (!application.eventStartAt ||
    (event.revision ?? 0) > (application.eventRevision ?? 0))) {
    return { title: event.title, startAt: event.startAt, endAt: event.endAt ?? event.startAt };
  }
  return {
    title: application.eventTitle,
    startAt: application.eventStartAt,
    endAt: application.eventEndAt ?? application.eventStartAt,
  };
}

export const tokyoTime = (input: string) => new Date(input + "+09:00");

const dateLabel = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
export const applicationDeadlineLabel = (event: AizuEvent) => {
  const deadline = event.applicationDeadline ?? event.startAt;
  return deadline?.toDate
    ? dateLabel.format(deadline.toDate()) + "（日本時間）"
    : "開催開始まで";
};
export const applicationClosed = (event: AizuEvent, now = Date.now()) =>
  now >=
  Math.min(
    event.startAt?.toMillis?.() ?? Infinity,
    event.applicationDeadline?.toMillis?.() ?? Infinity,
  );
export const isSimpleApplication = (event: AizuEvent) =>
  event.feeType !== "有料" && !event.applicationQuestions?.length;
export const questionOptionError = (options: string[] = []) => {
  if (options.length < 2 || options.length > 8)
    return "選択肢は2〜8件で入力してください。";
  const blank = options.findIndex((option) => !option.trim());
  if (blank >= 0) return `${blank + 1}件目の選択肢が空欄です。`;
  const long = options.findIndex((option) => option.trim().length > 80);
  if (long >= 0) return `${long + 1}件目の選択肢を80文字以内にしてください。`;
  return "";
};
export const trimQuestions = (questions: ApplicationQuestion[]) =>
  questions.map((question) => ({
    ...question,
    label: question.label.trim(),
    options:
      question.type === "select"
        ? (question.options?.map((item) => item.trim()) ?? [])
        : [],
  }));
export const deadlineError = (
  input: string,
  start: string,
  now = Date.now(),
) => {
  if (!input) return "";
  const millis = tokyoTime(input).getTime();
  if (!Number.isFinite(millis) || millis <= now)
    return "現在より後の日時を指定してください。";
  return start && millis >= tokyoTime(start).getTime()
    ? "開始日時より前を指定してください。"
    : "";
};
export const eventDates = (event: AizuEvent, duplicate = false) => ({
  startAtInput: duplicate ? "" : toDateTimeInput(event.startAt),
  endAtInput: duplicate ? "" : toDateTimeInput(event.endAt),
  applicationDeadlineInput: duplicate
    ? ""
    : toDateTimeInput(event.applicationDeadline ?? undefined),
  cancellationDeadlineInput: duplicate
    ? ""
    : toDateTimeInput(event.cancellationDeadline ?? undefined),
});
export const answerLabel = (value?: string | boolean) =>
  typeof value === "boolean"
    ? value
      ? "はい"
      : "いいえ"
    : value?.trim() || "未回答";

export function sameQuestions(current: ApplicationQuestion[], next: ApplicationQuestion[]) {
  return current.length === next.length && current.every((q, index) => {
    const n = next[index];
    return !!n && q.label === n.label && q.type === n.type && q.required === n.required &&
      Boolean(q.containsSensitiveInfo) === Boolean(n.containsSensitiveInfo) &&
      JSON.stringify(q.options ?? []) === JSON.stringify(n.options ?? []);
  });
}

export function answerMatchesQuestion(answer: ApplicationAnswer, question: ApplicationQuestion) {
  if (answer.questionId !== question.id || answer.label !== question.label) return false;
  if (!answer.questionType && question.type === "select") return false;
  if (answer.questionType && (
    answer.questionType !== question.type ||
    JSON.stringify(answer.questionOptions ?? []) !== JSON.stringify(question.options ?? [])
  )) return false;
  if (question.type === "checkbox") return typeof answer.value === "boolean" || answer.value === "";
  if (typeof answer.value !== "string") return false;
  return question.type !== "select" || !answer.value || question.options?.includes(answer.value) === true;
}
