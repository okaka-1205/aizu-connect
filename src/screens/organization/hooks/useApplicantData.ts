import { collection, onSnapshot, query, where } from "firebase/firestore";
import { useEffect, useState } from "react";
import { db } from "../../../lib/firebase";
import { timestampMillis } from "../../../lib/eventUtils";
import type { EventApplication } from "../../../types/domain";

type Load<T> = { scope: string; value: T | "error" };

// Never interpret an incomplete local cache (including an empty one) as zero.
type PendingApplications = { total: number; byEvent: { id: string; title: string; count: number }[] };

export function usePendingApplications(uid: string) {
  const [state, setState] = useState<Load<PendingApplications>>();
  useEffect(
    () =>
      onSnapshot(
        query(
          collection(db, "eventApplications"),
          where("organizationId", "==", uid),
          where("status", "==", "pending"),
        ),
        { includeMetadataChanges: true },
        (snapshot) => {
          if (snapshot.metadata.fromCache) {
            setState(undefined);
            return;
          }
          const groups = new Map<string, PendingApplications["byEvent"][number]>();
          for (const doc of snapshot.docs) {
            const {eventId, eventTitle} = doc.data() as EventApplication;
            if (!eventId) continue;
            const group = groups.get(eventId);
            if (group) group.count++;
            else groups.set(eventId, {id: eventId, title: eventTitle, count: 1});
          }
          setState({scope: uid, value: {total: snapshot.size, byEvent: [...groups.values()]}});
        },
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
