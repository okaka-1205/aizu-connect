import { useCallback, useEffect, useState } from "react";
import { subscribeStudentApplications } from "../repositories/studentRepository";
import type { EventApplication } from "../types/domain";
import { useLiveRead } from "./useLiveRead";

const PAGE_SIZE = 50;
const EMPTY_APPLICATIONS: EventApplication[] = [];
type ApplicationPage = { items: EventApplication[]; hasMore: boolean };

export function useStudentApplications(uid: string | null) {
  const [window, setWindow] = useState<{ uid: string; limit: number }>();
  const limit = window?.uid === uid ? window.limit : PAGE_SIZE;
  useEffect(() => {
    if (!uid) setWindow(undefined);
  }, [uid]);

  const listen = useCallback(
    (
      onValue: (page: ApplicationPage) => void,
      onError: () => void,
      onCache: () => void,
    ) => {
      if (!uid) return () => {};
      let hasMore = false;
      return subscribeStudentApplications(
        uid,
        (items) => onValue({ items, hasMore }),
        onError,
        limit,
        (more) => {
          hasMore = more;
        },
        onCache,
      );
    },
    [uid, limit],
  );
  const page = useLiveRead(uid, listen);

  return {
    applications: page.value?.items ?? EMPTY_APPLICATIONS,
    applicationsPhase: page.phase,
    retryApplications: page.retry,
    hasMoreApplications: page.value?.hasMore ?? false,
    loadMoreApplications: () => {
      if (!uid || !page.value?.hasMore || page.phase !== "ready") return;
      setWindow({ uid, limit: limit + PAGE_SIZE });
    },
  };
}
