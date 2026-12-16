import { collection, onSnapshot, query, where } from "firebase/firestore";
import { useEffect, useState } from "react";
import { db } from "../../../lib/firebase";
import { timestampMillis } from "../../../lib/eventUtils";
import type { EventApplication } from "../../../types/domain";

type Load<T> = { scope: string; value: T | "error" };

// Never interpret an incomplete local cache (including an empty one) as zero.
export function usePendingTotal(uid: string) {
  const [state, setState] = useState<Load<number>>();
  useEffect(
    () =>
      onSnapshot(
        query(
          collection(db, "eventApplications"),
          where("organizationId", "==", uid),
          where("status", "==", "pending"),
        ),
        { includeMetadataChanges: true },
        (snapshot) =>
          setState(
            snapshot.metadata.fromCache
              ? undefined
              : {
                  scope: uid,
                  value: snapshot.size,
                },
          ),
        () => setState({ scope: uid, value: "error" }),
      ),
    [uid],
  );
  return state?.scope === uid ? state.value : undefined;
}

// A single authoritative snapshot drives search, full selection, counts and CSV.
// Page only the rendered list so that changing pages cannot alter the totals.
export function useEventApplicants(uid: string, eventId: string | null) {
  const [state, setState] = useState<Load<EventApplication[]>>();
  const scope = JSON.stringify([uid, eventId]);
  useEffect(() => {
    setState(undefined);
    if (!eventId) return;
    return onSnapshot(
      query(
        collection(db, "eventApplications"),
        where("organizationId", "==", uid),
        where("eventId", "==", eventId),
      ),
      { includeMetadataChanges: true },
      (snapshot) => {
        if (snapshot.metadata.fromCache) {
          setState(undefined);
          return;
        }
        const value = snapshot.docs.map(
          (doc) => ({ ...doc.data(), id: doc.id }) as EventApplication,
        );
        value.sort(
          (a, b) => timestampMillis(b.createdAt) - timestampMillis(a.createdAt),
        );
        setState({ scope, value });
      },
      () => setState({ scope, value: "error" }),
    );
  }, [eventId, scope, uid]);
  return state?.scope === scope ? state.value : undefined;
}
