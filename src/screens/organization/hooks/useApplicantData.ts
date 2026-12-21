import { collection, onSnapshot, query, where } from "firebase/firestore";
import { useCallback, useEffect, useState } from "react";
import { httpsCallable } from "firebase/functions";
import { db, functions } from "../../../lib/firebase";
import { useLiveRead } from "../../../hooks/useLiveRead";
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
  const listen = useCallback((
    onValue: (value: EventApplication[]) => void, onError: () => void, onCache: () => void,
  ) => {
    if (!eventId) return () => {};
    return onSnapshot(
      query(collection(db, "eventApplications"),
        where("organizationId", "==", uid), where("eventId", "==", eventId)),
      { includeMetadataChanges: true },
      snapshot => {
        if (snapshot.metadata.fromCache) {
          onCache();
          return;
        }
        const items = snapshot.docs.map(doc => ({ ...doc.data(), id: doc.id } as EventApplication));
        items.sort((a, b) => timestampMillis(b.createdAt) - timestampMillis(a.createdAt));
        onValue(items);
      },
      onError,
    );
  }, [eventId, uid]);
  return useLiveRead(eventId ? JSON.stringify([uid, eventId]) : null, listen);
}

type EventCounts = { id: string; confirmed: number; pending: number };

export function useOrganizerEventCounts(uid: string, eventIds: string[]) {
  const scope = JSON.stringify(eventIds);
  const [state, setState] = useState<Load<EventCounts[]>>();
  const [attempt, setAttempt] = useState(0);
  const [updated, setUpdated] = useState<{scope:string; time:number}>();
  const ownerScope = JSON.stringify([uid, scope]);
  useEffect(() => {
    const events = JSON.parse(scope) as string[];
    if (!events.length) return;
    let current = true;
    let loading = false;
    const request = httpsCallable<{ eventIds: string[] }, EventCounts[]>(
      functions, "getOrganizerEventCounts",
    );
    const refresh = () => {
      if (document.hidden || loading) return;
      loading = true;
      void request({ eventIds: events }).then(({data}) => {
        if (current) {
          setState({scope: ownerScope, value: data});
          setUpdated({scope:ownerScope,time:Date.now()});
        }
      }).catch(() => {
        if (current) setState({scope: ownerScope, value: "error"});
      }).finally(() => { loading = false; });
    };
    refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => {
      current = false;
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [ownerScope, scope, attempt]);
  return {
    counts: state?.scope === ownerScope ? state.value : undefined,
    updatedAt: updated?.scope === ownerScope ? updated.time : undefined,
    refreshCounts: () => setAttempt(n => n + 1),
  };
}
