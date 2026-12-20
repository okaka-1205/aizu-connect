import { doc, updateDoc } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { useEffect, useMemo, useState, type SetStateAction } from "react";
import { getFirebaseErrorMessage } from "../../../lib/appLogic";
import { db, functions } from "../../../lib/firebase";
import type { EventApplication, SetNotice } from "../../../types/domain";
import { applicationStatusLabel } from "../../shared/applicationStatus";
import {
  filterOrganizationApplications,
  summarizeApplicants,
} from "../organizationDashboardLogic";

export function useManagedParticipants(
  selectedEventId: string | null,
  applications: EventApplication[],
  attendanceWindowOpen: boolean,
  setNotice: SetNotice,
) {
  const [applicantSearch, setApplicantSearch] = useState("");
  const [applicantStatusFilter, setApplicantStatusFilter] = useState<
    "all" | EventApplication["status"]
  >("all");
  const [participantQueryLimit, setParticipantQueryLimit] = useState(50);
  const [selection, setSelection] = useState<{
    eventId: string | null;
    ids: string[];
  }>();
  const selectedApplicantIds =
    selection?.eventId === selectedEventId ? selection.ids : [];
  const setSelectedApplicantIds = (value: SetStateAction<string[]>) => {
    setSelection((current) => ({
      eventId: selectedEventId,
      ids:
        typeof value === "function"
          ? value(current?.eventId === selectedEventId ? current.ids : [])
          : value,
    }));
  };
  const [bulkConfirmation, setBulkTarget] = useState<{
    eventId: string;
    title: string;
    ids: string[];
    scope: string;
  } | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [pendingUpdate, setPendingApplicationUpdate] = useState<{
    application: EventApplication;
    status: "rejected" | "absent";
  } | null>(null);

  const bulkTarget =
    bulkConfirmation?.eventId === selectedEventId ? bulkConfirmation : null;
  const pendingApplicationUpdate =
    pendingUpdate?.application.eventId === selectedEventId
      ? pendingUpdate
      : null;
  useEffect(() => {
    setParticipantQueryLimit(50);
    setSelection(undefined);
  }, [applicantSearch, applicantStatusFilter, selectedEventId]);

  useEffect(() => {
    setBulkTarget(null);
    setPendingApplicationUpdate(null);
  }, [selectedEventId]);

  const filteredApplications = useMemo(
    () =>
      filterOrganizationApplications(
        applications,
        applicantSearch,
        applicantStatusFilter,
      ),
    [applicantSearch, applicantStatusFilter, applications],
  );
  const visibleApplications = filteredApplications.slice(
    0,
    participantQueryLimit,
  );
  const pendingIds = filteredApplications
    .filter((row) => row.status === "pending")
    .map((row) => row.id);
  const hasMoreParticipants =
    filteredApplications.length > participantQueryLimit;
  const applicantFilterLabel = [
    applicantSearch.trim()
      ? `検索「${applicantSearch.trim()}」`
      : "検索条件なし",
    applicantStatusFilter === "all"
      ? "すべての状態"
      : applicationStatusLabel(applicantStatusFilter),
  ].join("・");
  const applicantMetrics = useMemo(
    () => summarizeApplicants(applications),
    [applications],
  );
  const updateApplicationStatus = async (
    application: EventApplication,
    status: EventApplication["status"],
  ) => {
    if (application.eventId !== selectedEventId) return;
    if (
      (status === "attended" || status === "absent") &&
      !attendanceWindowOpen
    ) {
      setNotice("出欠の確定は開催3時間前から行えます。", "error");
      return;
    }
    try {
      const result = await httpsCallable<object, { updated: number }>(
        functions,
        "updateEventParticipants",
      )({
        eventId: application.eventId,
        ids: [application.id],
        status,
      });
      setNotice(
        result.data.updated
          ? "参加者の状態を更新しました。"
          : "参加者の状態が変わっています。再確認してください。",
        result.data.updated ? "success" : "info",
      );
    } catch (error) {
      setNotice(getFirebaseErrorMessage(error), "error");
    }
  };

  const bulkUpdateApplications = async (
    targetStatus: "confirmed" | "attended",
    selection = selectedApplicantIds,
    eventId = selectedEventId,
  ) => {
    if (
      !eventId ||
      eventId !== selectedEventId ||
      !selection.length ||
      bulkBusy
    )
      return;
    if (targetStatus === "attended" && !attendanceWindowOpen) {
      setNotice("出席の確定は開催3時間前から行えます。", "error");
      return;
    }
    const update = httpsCallable<
      { eventId: string; ids: string[]; status: string },
      { updated: number; skipped: number }
    >(functions, "updateEventParticipants");
    const submittedSelection = selectedApplicantIds;
    let updated = 0,
      skipped = 0,
      failed = 0;
    setBulkBusy(true);
    try {
      for (let offset = 0; offset < selection.length; offset += 75) {
        const ids = selection.slice(offset, offset + 75);
        try {
          const { data } = await update({ eventId, ids, status: targetStatus });
          updated += data.updated;
          skipped += data.skipped;
        } catch {
          failed += ids.length;
        }
      }
      setSelection((current) =>
        current?.eventId === eventId && current.ids === submittedSelection
          ? undefined
          : current,
      );
      setNotice(
        (targetStatus === "confirmed"
          ? `${updated}名を参加確定にしました。`
          : `${updated}名を出席として記録しました。`) +
          ` 対象外 ${skipped}件・失敗 ${failed}件。`,
        failed ? "error" : "success",
      );
    } finally {
      setBulkBusy(false);
    }
  };

  const saveOrganizerNote = async (
    application: EventApplication,
    organizerNote: string,
  ) => {
    await updateDoc(doc(db, "eventApplications", application.id), {
      organizerNote: organizerNote.trim().slice(0, 500),
    });
    setNotice(
      `${application.studentName}さんの運営メモを保存しました。`,
      "success",
    );
  };

  return {
    applicantSearch,
    setApplicantSearch,
    applicantStatusFilter,
    setApplicantStatusFilter,
    setParticipantQueryLimit,
    selectedApplicantIds,
    setSelectedApplicantIds,
    bulkTarget,
    setBulkTarget,
    bulkBusy,
    pendingApplicationUpdate,
    setPendingApplicationUpdate,
    visibleApplications,
    filteredApplications,
    pendingIds,
    hasMoreParticipants,
    applicantFilterLabel,
    applicantMetrics,
    updateApplicationStatus,
    bulkUpdateApplications,
    saveOrganizerNote,
  };
}
