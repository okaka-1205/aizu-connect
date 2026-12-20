import type { StudentPollTask } from "../screens/student/DiscoverTabs";
import { requestQuestionnaire } from "./questionnaireRepository";

export type OrganizerPoll = {
  id: string;
  title: string;
  deadline: number;
  answered: number;
  total: number;
  eventId: string;
};

export const studentPollReadKey = (eventId: string, status: string) =>
  JSON.stringify([eventId, status]);

export async function loadStudentPollEvents(keys: string[]) {
  const pages = Array.from({length: Math.ceil(keys.length / 30)}, (_, index) =>
    keys.slice(index * 30, (index + 1) * 30).map(key => ({
      key,
      eventId: (JSON.parse(key) as [string, string])[0],
    })),
  );
  const result = new Map<string, StudentPollTask[]>();
  await Promise.allSettled(pages.map(async page => {
    const items = await requestQuestionnaire<StudentPollTask[]>(
      "pendingPolls", { eventIds: page.map(event => event.eventId) },
    );
    const byEvent = new Map(page.map(event => [event.eventId, [] as StudentPollTask[]]));
    for (const item of items) byEvent.get(item.eventId)?.push(item);
    for (const event of page) result.set(event.key, byEvent.get(event.eventId) ?? []);
  }));
  return result;
}

export async function loadOrganizerPollEvents(keys: string[], isVisible: () => boolean) {
  const result = new Map<string, OrganizerPoll[]>();
  await Promise.allSettled(keys.map(async eventId => {
    const items: OrganizerPoll[] = [];
    let after: string | undefined;
    do {
      const page: {
        items: Array<Omit<OrganizerPoll, "eventId">>;
        next: string | null;
      } = await requestQuestionnaire("pollWorkloadPage", {
        eventId, ...(after ? { after } : {}),
      });
      items.push(...page.items.map(poll => ({ ...poll, eventId })));
      after = page.next ?? undefined;
    } while (after && isVisible());
    if (!after) result.set(eventId, items);
  }));
  return result;
}
