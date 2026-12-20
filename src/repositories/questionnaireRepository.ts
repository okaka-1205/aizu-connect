import { httpsCallable } from "firebase/functions";
import { functions } from "../lib/firebase";

export type QuestionnaireInput = Record<string, unknown>;
export async function requestQuestionnaire<T>(
  action: string,
  data: QuestionnaireInput = {},
) {
  return (
    await httpsCallable<QuestionnaireInput, T>(
      functions,
      "eventQuestionnaires",
    )({ action, ...data })
  ).data;
}

type QuestionnaireQuery = {
  label: string;
  kind: "single" | "multiple" | "text" | "dates";
  options: string[];
};
export type QuestionnairePoll = {
  pending?: boolean;
  reminderRevision?: string | null;
  reminderAt?: number | null;
  reminderSentAt?: number | null;
  reminderCount?: number | null;
  initialCount?: number | null;
  initialSent?: number | null;
  initialExpired?: boolean;
  reminderResult?: "expired" | "retrying" | "processed" | null;
  eventTitle: string;
  startAt: number | null;
  id: string;
  title: string;
  deadline: number;
  audience: string;
  questions: QuestionnaireQuery[];
};
