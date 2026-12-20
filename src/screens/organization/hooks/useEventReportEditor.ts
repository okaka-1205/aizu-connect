import { useState } from "react";
import { getFirebaseErrorMessage } from "../../../lib/appLogic";
import { uploadImage } from "../../../lib/storage";
import { saveEventReport } from "../../../repositories/engagementRepository";
import type {
  AizuEvent,
  EventApplication,
  SetNotice,
} from "../../../types/domain";

type ReportDraft = { summary: string; files: File[]; confirmed: boolean };

export function useEventReportEditor(
  uid: string,
  eventId: string | null,
  setNotice: SetNotice,
) {
  // Keep drafts when changing event or section. Remove the submitted draft after a successful save.
  const [drafts, setDrafts] = useState<Record<string, ReportDraft>>({});
  const [publishingId, setPublishingId] = useState<string>();
  const draft = eventId ? drafts[eventId] : undefined;
  const summary = draft?.summary ?? "";
  const files = draft?.files ?? [];
  const confirmed = draft?.confirmed ?? false;

  const update = (edit: Partial<ReportDraft>) => {
    if (!eventId) return;
    setDrafts((current) => ({
      ...current,
      [eventId]: {
        summary: "",
        files: [],
        ...current[eventId],
        confirmed: false,
        ...edit,
      },
    }));
  };

  const publish = async (
    event: AizuEvent,
    applications: EventApplication[],
  ) => {
    if (event.id !== eventId || publishingId || !summary.trim() || !confirmed)
      return;
    setPublishingId(event.id);
    try {
      const imageUrls = await Promise.all(
        files
          .slice(0, 4)
          .map((file, index) =>
            uploadImage(
              file,
              `event-reports/${uid}/${event.id}/${Date.now()}-${index}`,
            ),
          ),
      );
      await saveEventReport({
        eventId: event.id,
        organizationId: uid,
        title: `${event.title} 活動報告`,
        summary: summary.trim().slice(0, 2000),
        imageUrls,
        participantCount: applications.filter(
          (application) =>
            application.eventId === event.id &&
            application.status === "attended",
        ).length,
        status: "published",
        rightsConfirmed: true,
      });
      setDrafts((current) => {
        if (current[event.id] !== draft) return current;
        const next = { ...current };
        delete next[event.id];
        return next;
      });
      setNotice("活動報告を公開しました。", "success");
    } catch (error) {
      setNotice(getFirebaseErrorMessage(error), "error");
    } finally {
      setPublishingId(undefined);
    }
  };

  return {
    summary,
    files,
    confirmed,
    update,
    publish,
    publishing: Boolean(publishingId),
    savingThisEvent: publishingId === eventId,
  };
}
