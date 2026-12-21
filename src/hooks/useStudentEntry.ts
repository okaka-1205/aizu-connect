import { useState } from "react";
import { useEntry } from "./useEntry";
import type {
  AizuEvent,
  NotificationItem,
  SetNotice,
  Tab,
} from "../types/domain";

type EventDestination = { eventId: string; noticeId?: string; notificationId?:string };
type ContactDestination = EventDestination & {
  messageId?: string;
  inquiry: boolean;
};

export function useStudentEntry(
  uid: string | null,
  readyUid: string | null,
  actions: {
    openEvent: (event: AizuEvent) => void;
    setTab: (tab: Tab) => void;
    notice: SetNotice;
  },
) {
  const [contact, setContact] = useState<{
    uid: string;
    destination: ContactDestination;
  }>();
  const [poll, setPoll] = useState<{
    uid: string;
    destination: EventDestination;
  }>();
  const [consumed, setConsumed] = useState<{
    uid: string;
    applicationId: string;
  }>();

  const openPoll = (eventId: string, noticeId?: string, notificationId?:string) => {
    if (uid) setPoll({ uid, destination: { eventId, noticeId, notificationId } });
  };

  const openContactNotification = (item: NotificationItem, notificationId?:string) => {
    if (!uid || !item.targetId) return false;
    const eventId = item.targetId;
    if (item.targetType === "event_poll") {
      openPoll(eventId, item.noticeId, notificationId);
      return true;
    }
    if (
      item.targetType !== "event_notice" &&
      item.targetType !== "event_inquiry"
    )
      return false;
    setContact({
      uid,
      destination: {
        eventId,
        noticeId: item.noticeId, notificationId,
        messageId: item.inquiryMessageId,
        inquiry: item.targetType === "event_inquiry",
      },
    });
    return true;
  };

  const {arrival,failed,retry,dismiss,openApplicationNotice} = useEntry(readyUid, {
    ...actions,
    openNotice: item => openContactNotification(item,item.id),
  });
  return {
    openApplicationNotice: (id:string) => {
      setConsumed(undefined);
      openApplicationNotice(id);
    },
    arrival, entryFailed:failed, retryEntry:retry, dismissEntry:dismiss,
    consumedEntry: consumed?.uid === uid ? consumed.applicationId : undefined,
    consumeArrival: () => {
      if (uid && arrival)
        setConsumed({ uid, applicationId: arrival.application.id });
    },
    contactNotice: contact?.uid === uid ? contact.destination : undefined,
    pollNotice: poll?.uid === uid ? poll.destination : undefined,
    openContactNotification,
    openPoll,
    closeContact: () => setContact(undefined),
    closePoll: () => setPoll(undefined),
    clearStudentDestinations: () => {
      setContact(undefined);
      setPoll(undefined);
      setConsumed(undefined);
    },
  };
}
