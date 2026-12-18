import { useEffect, useState } from "react";
import { getFirebaseErrorMessage } from "../lib/appLogic";
import { subscribeStudentApplications } from "../repositories/studentRepository";
import type { EventApplication, SetNotice } from "../types/domain";

const PAGE_SIZE = 50;
const EMPTY_APPLICATIONS: EventApplication[] = [];

export function useStudentApplications(
  uid: string | null,
  setNotice: SetNotice,
) {
  const [window, setWindow] = useState<{ uid: string; limit: number }>();
  const [page, setPage] = useState<{
    uid: string;
    items: EventApplication[];
    hasMore: boolean;
  }>();
  const limit = window?.uid === uid ? window.limit : PAGE_SIZE;
  const current = page?.uid === uid ? page : undefined;

  useEffect(() => {
    if (uid) return;
    setWindow(undefined);
    setPage(undefined);
  }, [uid]);

  useEffect(() => {
    if (!uid) return;
    let active = true;
    let hasMore = false;
    const unsubscribe = subscribeStudentApplications(
      uid,
      (items) => {
        if (active) setPage({ uid, items, hasMore });
      },
      (error) => {
        if (active) setNotice(getFirebaseErrorMessage(error), "error");
      },
      limit,
      (more) => {
        hasMore = more;
      },
    );
    return () => {
      active = false;
      unsubscribe();
    };
  }, [uid, limit, setNotice]);

  return {
    applications: current?.items ?? EMPTY_APPLICATIONS,
    hasMoreApplications: current?.hasMore ?? false,
    loadMoreApplications: () => {
      if (uid && current?.hasMore) setWindow({ uid, limit: limit + PAGE_SIZE });
    },
  };
}
