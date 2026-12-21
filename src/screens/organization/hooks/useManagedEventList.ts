import { useEffect, useMemo, useRef, useState } from "react";
import { preferredScrollBehavior } from "../../../lib/eventUtils";
import type { AizuEvent } from "../../../types/domain";
import { filterOrganizationEvents } from "../organizationDashboardLogic";
import { useOrganizerEventCounts } from "./useApplicantData";

export const MANAGED_EVENTS_PER_PAGE = 10;

export function useManagedEventList(
  uid: string,
  events: AizuEvent[],
  showingList: boolean,
) {
  const [eventSearch, setEventSearch] = useState("");
  const [eventStatusFilter, setEventStatusFilter] = useState<
    "all" | AizuEvent["status"]
  >("all");
  const [eventSort, setEventSort] = useState<"date" | "newest">("date");
  const [eventPageState, setEventPageState] = useState({
    criteria: "",
    page: 1,
  });
  const eventListPosition = useRef<{ y: number; focusId: string } | undefined>(
    undefined,
  );
  const [returnToEventList, setReturnToEventList] = useState(false);
  const eventListRef = useRef<HTMLDivElement>(null);
  const visibleEvents = useMemo(
    () =>
      filterOrganizationEvents(
        events,
        eventSearch,
        eventStatusFilter,
        eventSort,
      ),
    [eventSearch, eventSort, eventStatusFilter, events],
  );
  const eventPageCriteria = JSON.stringify([
    eventSearch,
    eventStatusFilter,
    eventSort,
  ]);
  const eventPageCount = Math.max(
    1,
    Math.ceil(visibleEvents.length / MANAGED_EVENTS_PER_PAGE),
  );
  const eventPage =
    eventPageState.criteria === eventPageCriteria
      ? Math.min(eventPageState.page, eventPageCount)
      : 1;
  const eventPageStart = (eventPage - 1) * MANAGED_EVENTS_PER_PAGE;
  const pagedEvents = visibleEvents.slice(
    eventPageStart,
    eventPageStart + MANAGED_EVENTS_PER_PAGE,
  );
  const {counts:eventCounts, updatedAt:countsTime, refreshCounts} = useOrganizerEventCounts(
    uid,
    showingList ? pagedEvents.map((event) => event.id) : [],
  );
  useEffect(() => {
    if (!showingList || !eventListPosition.current) return;
    const { y, focusId } = eventListPosition.current;
    const request = window.requestAnimationFrame(() => {
      document.getElementById(focusId)?.focus({ preventScroll: true });
      window.scrollTo({ top: y, behavior: "instant" });
      eventListPosition.current = undefined;
      setReturnToEventList(false);
    });
    return () => window.cancelAnimationFrame(request);
  }, [showingList]);
  const changeEventPage = (page: number) => {
    setEventPageState({ criteria: eventPageCriteria, page });
    window.requestAnimationFrame(() => {
      eventListRef.current?.focus({ preventScroll: true });
      eventListRef.current?.scrollIntoView({
        block: "start",
        behavior: preferredScrollBehavior(),
      });
    });
  };
  return {
    eventSearch,
    setEventSearch,
    eventStatusFilter,
    setEventStatusFilter,
    eventSort,
    setEventSort,
    eventListRef,
    visibleEvents,
    eventPageCount,
    eventPage,
    eventPageStart,
    pagedEvents,
    eventCounts, countsTime, refreshCounts,
    changeEventPage,
    resetEventPage: () => setEventPageState({ criteria: "", page: 1 }),
    returnToEventList,
    rememberEventListPosition: (focusId: string) => {
      eventListPosition.current = { y: window.scrollY, focusId };
      setReturnToEventList(true);
    },
    clearEventListPosition: () => {
      eventListPosition.current = undefined;
      setReturnToEventList(false);
    },
  };
}
