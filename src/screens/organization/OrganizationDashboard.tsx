import { checkInPeriod, checkInWindow } from "../../lib/entryLinks";
import {
  collection,
  doc,
  getCountFromServer,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Flag,
  Plus,
  Search,
  Settings,
  ShieldCheck,
  UserRound,
  UsersRound,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { ImageCropDialog } from "../../components/ImageCropDialog";
import { NoticeBanner } from "../../components/ui/AppPrimitives";
import { useNoticeState } from "../../hooks/useNoticeState";
import { useRoomDrafts } from "../../hooks/useRoomDrafts";
import { useRoomConversation } from "../../hooks/useRoomConversation";
import {
  getFirebaseErrorMessage,
  isAttendanceWindowOpen,
} from "../../lib/appLogic";
import {
  preferredScrollBehavior,
  revokeObjectUrl,
  timestampMillis,
} from "../../lib/eventUtils";
import { db, functions } from "../../lib/firebase";
import {
  loadChatPreferencesForRooms,
  sendChatAttachment,
  sendChatTextMessage,
  subscribeChatRoomsForUser,
} from "../../repositories/chatRepository";
import {
  deleteChatMessage,
  editChatMessage,
} from "../../repositories/engagementRepository";
import type {
  AccountDeletionRequest,
  AizuEvent,
  AppUser,
  ChatMessage,
  ChatPreference,
  ChatRoom,
  EventApplication,
  NotificationItem,
} from "../../types/domain";
import { AccountDeletionPanel } from "../shared/AccountDeletionPanel";
import { EventDrawer } from "../shared/EventDrawer";
import { EventContactButton, EventContacts } from "../shared/EventContacts";
import { OrganizerTaskQueue } from "./components/OrganizerTaskQueue";
import { EventDeliveryHistory } from "../shared/EventDeliveryHistory";
import { EventQuestionnaires } from "../shared/EventQuestionnaires";
import { MessagesTab } from "../shared/MessagesTab";
import {
  ActionReasonDialog,
  EmptyRoleState,
  RoleShell,
} from "../shared/RoleScreenPrimitives";
import { applicationStatusLabel } from "../shared/applicationStatus";
import { EventReportEditor } from "./components/EventReportEditor";
import { useEventReportEditor } from "./hooks/useEventReportEditor";
import { OrganizerCheckIn } from "./components/OrganizerCheckIn";
import { EventSurveyResults } from "./components/EventSurveyResults";
import { RecruitmentLink } from "./components/RecruitmentLink";
import { OrganizationEventForm } from "./components/OrganizationEventForm";
import { ParticipantReport } from "./components/ParticipantReport";
import { OrganizationNavigation } from "./components/OrganizationNavigation";
import { StaffManager, StaffAssignments } from "./components/EventStaff";
import { EventSeries } from "./components/EventSeries";
import { usePendingApplications, useEventApplicants } from "./hooks/useApplicantData";
import { MANAGED_EVENTS_PER_PAGE, useManagedEventList } from "./hooks/useManagedEventList";
import { useManagedParticipants } from "./hooks/useManagedParticipants";
import { useOrganizationEventEditor } from "./hooks/useOrganizationEventEditor";
import {
  countUnreadChats,
} from "./organizationDashboardLogic";

type OrganizationView =
  "home" | "create" | "events" | "participants" | "messages" | "settings";

const organizationViews: OrganizationView[] = [
  "home",
  "create",
  "events",
  "participants",
  "messages",
  "settings",
];


export function OrganizationDashboard({
  appUser,
  accountDeletionRequest,
  onRequestAccountDeletion,
  onCancelAccountDeletion,
  onClose,
  onLogout,
}: {
  appUser: AppUser;
  accountDeletionRequest: AccountDeletionRequest | null;
  onRequestAccountDeletion: (reason: string) => Promise<void>;
  onCancelAccountDeletion: () => Promise<void>;
  onClose?: () => void;
  onLogout: () => void;
}) {
  const [activeView, setActiveView] = useState<OrganizationView>(() => {
    const candidate = new URLSearchParams(window.location.search).get(
      "orgView",
    );
    return organizationViews.includes(candidate as OrganizationView)
      ? (candidate as OrganizationView)
      : "home";
  });
  const [events, setEvents] = useState<AizuEvent[]>([]);
  const { eventSearch, setEventSearch, eventStatusFilter, setEventStatusFilter, eventSort,
    setEventSort, eventListRef, visibleEvents, eventPageCount, eventPage, eventPageStart, resetEventPage,
    pagedEvents, eventCounts, changeEventPage, returnToEventList,
    rememberEventListPosition, clearEventListPosition,
  } = useManagedEventList(appUser.uid, events, activeView === "events");
  const [eventQueryLimit, setEventQueryLimit] = useState(50);
  const [hasMoreManagedEvents, setHasMoreManagedEvents] = useState(false);
  const [managementSection, setManagementSection] = useState("participants");
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const pendingApplications = usePendingApplications(appUser.uid);
  const pendingTotal = pendingApplications === "error" ? "error" : pendingApplications?.total;
  const applicantData = useEventApplicants(appUser.uid, selectedEventId);
  const applications = useMemo(() => Array.isArray(applicantData) ? applicantData : [], [applicantData]);
  const [notice, noticeTone, setNotice] = useNoticeState();
  const [chatRooms, setChatRooms] = useState<ChatRoom[]>([]);
  const [chatRoomQueryLimit, setChatRoomQueryLimit] = useState(50);
  const [hasMoreChatRooms, setHasMoreChatRooms] = useState(false);
  const [activeRoomId, setActiveRoomId] = useState<string | null>(null);
  const {messageDraft, setMessageDraft, sendDraft} = useRoomDrafts(appUser.uid, activeRoomId);
  const [chatPreferences, setChatPreferences] = useState<ChatPreference[]>([]);
  const mutedChatRoomIds = useMemo(
    () =>
      chatPreferences
        .filter((preference) => preference.muted)
        .map((preference) => preference.roomId),
    [chatPreferences],
  );
  const chatRoomIdsKey = useMemo(
    () =>
      chatRooms
        .map((room) => room.id)
        .sort()
        .join("\n"),
    [chatRooms],
  );
  const {
    chatMessages,
    hasOlderChatMessages,
    chatReadReceipts,
    loadOlderMessages,
    resetMessageWindow,
  } = useRoomConversation({
    roomId: activeRoomId,
    userId: appUser.uid,
    setNotice,
  });
  const [proposals, setProposals] = useState<Record<string, AizuEvent>>({});
  useEffect(() => onSnapshot(query(collection(db, "eventRevisions"),
    where("createdBy", "==", appUser.uid)), snapshot =>
    setProposals(Object.fromEntries(snapshot.docs.map(row => [row.id, row.data() as AizuEvent]))),
    () => setNotice("変更案の状態を取得できませんでした。", "error")
  ), [appUser.uid, setNotice]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [inquiryNotifications, setInquiryNotifications] = useState<NotificationItem[]>([]);
  const [openedTaskInquiry, setOpenedTaskInquiry] = useState<{eventId: string; threadId: string}>();
  const [taskRefresh, refreshTasks] = useState(0);
  const [openedInquiry, setOpenedInquiry] = useState<NotificationItem | null>(null);
  const markInquiryRead = (item: NotificationItem) =>
    updateDoc(doc(db, "notifications", item.id), {isRead: true})
      .catch(() => setNotice("問い合わせ通知を既読にできませんでした。", "error"));
  const [notificationQueryLimit, setNotificationQueryLimit] = useState(50);
  const [hasMoreNotifications, setHasMoreNotifications] = useState(false);
  const [eventCancellationTarget, setEventCancellationTarget] =
    useState<AizuEvent | null>(null);
  const report = useEventReportEditor(appUser.uid, selectedEventId, setNotice);
  const organizationName = appUser.organizationName || appUser.displayName;
  const selectedEvent = events.find((event) => event.id === selectedEventId);
  const [answersQueueOpen, setAnswersQueueOpen] = useState(false);
  const [overviewPoll, setOverviewPoll] = useState<{id: string}>();
  const [overviewPollVisit, setOverviewPollVisit] = useState(0);
  const openOverviewPoll = (id: string) => {
    setOverviewPoll({id});
    setOverviewPollVisit(n => n + 1);
    setManagementSection("answers");
  };
  type OrganizerPoll = {
    id: string; title: string; deadline: number; answered: number; total: number;
    eventId: string; eventTitle: string;
  };
  const [workload, setWorkload] = useState<{
    scope: string; polls: OrganizerPoll[]; errors: number;
  }>();
  const [workloadLimit, setWorkloadLimit] = useState(10);
  const publishedWorkloadEvents = events.filter(event => event.status === "published");
  const workloadEvents = activeView === "home" && answersQueueOpen
    ? publishedWorkloadEvents.slice(0, workloadLimit)
    : activeView === "participants" && managementSection === "overview" &&
      selectedEvent?.status === "published" ? [selectedEvent] : [];
  const workloadScope = JSON.stringify(workloadEvents.map(({id, title}) => ({id, title})));
  useEffect(() => {
    const scope = JSON.parse(workloadScope) as { id: string; title: string }[];
    if (!scope.length) return;
    let current = true;
    let loading = false;
    const visible = () => document.visibilityState === "visible";
    const load = async () => {
      if (!current || !visible() || loading) return;
      loading = true;
      const loadPolls = httpsCallable<
        {action: string; eventId: string; after?: string},
        {items: Array<Omit<OrganizerPoll, "eventId" | "eventTitle">>; next: string | null}
      >(functions, "eventQuestionnaires");
      const result = await Promise.allSettled(scope.map(async (event) => {
        const polls: OrganizerPoll[] = [];
        let after: string | undefined;
        do {
          const {data} = await loadPolls({action: "pollWorkloadPage", eventId: event.id, ...(after ? {after} : {})});
          polls.push(...data.items.map(poll => ({...poll, eventId: event.id, eventTitle: event.title})));
          after = data.next ?? undefined;
        } while (current && visible() && after);
        return after ? null : polls;
      }));
      loading = false;
      if (!current || !visible()) return;
      if (result.some(item => item.status === "fulfilled" && item.value === null)) {
        void load();
        return;
      }
      const polls = result.flatMap(item => item.status === "fulfilled" ? item.value ?? [] : []);
      const errors = result.filter(item => item.status === "rejected").length;
      setWorkload({scope: workloadScope, polls: polls.sort((a, b) => a.deadline - b.deadline), errors});
    };
    void load();
    const refresh = () => void load();
    const timer = window.setInterval(refresh, 60000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      current = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [workloadScope]);
  const relevantWorkload = workload?.scope === workloadScope ? workload : undefined;
  const [managementTime, setManagementTime] = useState(Date.now);
  const startMillis = selectedEvent?.startAt ? timestampMillis(selectedEvent.startAt) : NaN;
  const endMillis = selectedEvent?.endAt ? timestampMillis(selectedEvent.endAt) : undefined;
  const period = checkInPeriod(startMillis, endMillis);
  const checkInOpensAt = period?.opensAt;
  const checkInClosesAt = period?.closesAt;
  const isPublished = selectedEvent?.status === "published";
  const canDistributeCode = isPublished && checkInWindow(startMillis, endMillis, managementTime);
  useEffect(() => {
    if (!selectedEventId) return;
    const update = () => setManagementTime(Date.now());
    update();
    const timer = window.setInterval(update, 15000);
    const now = Date.now();
    const boundaryTimers = [checkInOpensAt, checkInClosesAt != null ? checkInClosesAt + 1 : undefined]
      .flatMap(at => at !== undefined && at > now && at - now <= 2_147_483_647
        ? [window.setTimeout(update, at - now)] : []);
    window.addEventListener("focus", update);
    return () => {
      window.clearInterval(timer);
      boundaryTimers.forEach(id => window.clearTimeout(id));
      window.removeEventListener("focus", update);
    };
  }, [selectedEventId, checkInOpensAt, checkInClosesAt]);
  const phaseAction = !isPublished
    ? undefined
    : (endMillis ?? checkInClosesAt ?? Infinity) < managementTime
      ? {section: "report", label: "活動報告を作成"}
      : canDistributeCode
        ? {section: "checkin", label: "受付を開く"}
        : {section: "participants", label: "参加申請を確認"};
  const attendanceWindowOpen = Boolean(
    selectedEvent &&
    selectedEvent.status === "published" &&
    isAttendanceWindowOpen(timestampMillis(selectedEvent.startAt), managementTime),
  );
  const {
    applicantSearch, setApplicantSearch, applicantStatusFilter, setApplicantStatusFilter,
    setParticipantQueryLimit, selectedApplicantIds, setSelectedApplicantIds, bulkTarget,
    setBulkTarget, bulkBusy, pendingApplicationUpdate, setPendingApplicationUpdate,
    visibleApplications, filteredApplications, pendingIds, hasMoreParticipants,
    applicantFilterLabel, applicantMetrics, updateApplicationStatus,
    bulkUpdateApplications, saveOrganizerNote,
  } = useManagedParticipants(selectedEventId, applications, attendanceWindowOpen, setNotice);
  const unreadChatCounts = useMemo(
    () => countUnreadChats(notifications),
    [notifications],
  );
  const unreadChatTotal = Object.values(unreadChatCounts).reduce(
    (sum, count) => sum + count,
    0,
  );

  const showOrganizationView = (view: OrganizationView) => {
    if (view === "home") clearEventListPosition();
    setActiveView(view);
    const url = new URL(window.location.href);
    if (view === "home") url.searchParams.delete("orgView");
    else url.searchParams.set("orgView", view);
    window.history.pushState(
      { ...window.history.state, orgView: view },
      "",
      `${url.pathname}${url.search}${url.hash}`,
    );
    window.scrollTo({ top: 0, behavior: preferredScrollBehavior() });
  };

  useEffect(() => {
    const handlePopState = () => {
      const candidate = new URLSearchParams(window.location.search).get(
        "orgView",
      );
      setActiveView(
        organizationViews.includes(candidate as OrganizationView)
          ? (candidate as OrganizationView)
          : "home",
      );
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  const loadEvents = useCallback(async () => {
    const snapshot = await getDocs(
      query(
        collection(db, "events"),
        where("createdBy", "==", appUser.uid),
        orderBy("createdAt", "desc"),
        limit(eventQueryLimit + 1),
      ),
    );
    setEvents(
      snapshot.docs.slice(0, eventQueryLimit).map((eventDoc) => ({
        id: eventDoc.id,
        ...eventDoc.data(),
      })) as AizuEvent[],
    );
  }, [appUser.uid, eventQueryLimit]);
  const editor = useOrganizationEventEditor({
    appUser,
    organizationName,
    loadEvents,
    showOrganizationView,
    setSelectedEventId,
    setNotice,
  });
  const {
    editingEventId,
    setEditingEventId,
    eventImageFile,
    setEventImageFile,
    eventImagePreview,
    setEventImagePreview,
    eventImageSourceFile,
    setEventImageSourceFile,
    eventImageSourcePreview,
    setEventImageSourcePreview,
    isEventImageReviewOpen,
    setIsEventImageReviewOpen,
    isEventPreviewOpen,
    setIsEventPreviewOpen,
    setEventImageInputKey,
    editManagedEvent,
    duplicateEvent,
    buildPreviewEvent,
  } = editor;

  useEffect(() => {
    const eventsQuery = query(
      collection(db, "events"),
      where("createdBy", "==", appUser.uid),
      orderBy("createdAt", "desc"),
      limit(eventQueryLimit + 1),
    );
    return onSnapshot(
      eventsQuery,
      (snapshot) => {
        setHasMoreManagedEvents(snapshot.size > eventQueryLimit);
        setEvents(
          snapshot.docs.slice(0, eventQueryLimit).map((eventDoc) => ({
            id: eventDoc.id,
            ...eventDoc.data(),
          })) as AizuEvent[],
        );
      },
      () => setNotice("掲載した活動を取得できませんでした。", "error"),
    );
  }, [appUser.uid, eventQueryLimit, setNotice]);

  useEffect(() => {
    const notificationsQuery = query(
      collection(db, "notifications"),
      where("recipientId", "==", appUser.uid),
      orderBy("createdAt", "desc"),
      limit(notificationQueryLimit + 1),
    );
    return onSnapshot(
      notificationsQuery,
      (snapshot) => {
        setHasMoreNotifications(snapshot.size > notificationQueryLimit);
        setNotifications(
          snapshot.docs
            .slice(0, notificationQueryLimit)
            .map((notificationDoc) => ({
              id: notificationDoc.id,
              ...notificationDoc.data(),
            })) as NotificationItem[],
        );
      },
      () => setNotice("通知を取得できませんでした。", "error"),
    );
  }, [appUser.uid, notificationQueryLimit, setNotice]);

  const [inquiryOpen, setInquiryOpen] = useState(false);
  const [inquiryLimit, setInquiryLimit] = useState(25);
  const [inquiryCount, setInquiryCount] = useState<number>();
  useEffect(() => {
    const unread = query(collection(db, "notifications"),
      where("recipientId", "==", appUser.uid),
      where("targetType", "==", "event_inquiry"),
      where("isRead", "==", false));
    let generation = 0;
    const failed = () => setNotice("個別問い合わせの通知を取得できませんでした。", "error");
    const count = () => {
      const request = ++generation;
      void getCountFromServer(unread).then(result => {
        if (generation === request) setInquiryCount(result.data().count);
      }).catch(() => {if (generation === request) failed();});
    };
    const size = inquiryOpen ? inquiryLimit : 1;
    const stop = onSnapshot(query(unread, orderBy("createdAt","desc"), limit(size)), snapshot => {
      setInquiryNotifications(inquiryOpen ? snapshot.docs.map(item =>
        ({...item.data(), id:item.id}) as NotificationItem) : []);
      if (snapshot.size < size && !snapshot.metadata.fromCache) {
        generation++;
        setInquiryCount(snapshot.size);
      } else count();
    }, failed);
    // Another tab can mark an item outside the visible page as read.
    const timer = window.setInterval(() => {if (!document.hidden) count();}, 60000);
    window.addEventListener("focus", count);
    return () => {
      generation++;
      stop();
      window.clearInterval(timer);
      window.removeEventListener("focus", count);
    };
  }, [appUser.uid, inquiryLimit, inquiryOpen, setNotice]);

  useEffect(
    () =>
      subscribeChatRoomsForUser(
        appUser.uid,
        (rooms, hasMore) => {
          setChatRooms(rooms);
          setHasMoreChatRooms(hasMore);
          setActiveRoomId((current) => current ?? rooms[0]?.id ?? null);
        },
        () => setNotice("メッセージを取得できませんでした。", "error"),
        chatRoomQueryLimit,
      ),
    [appUser.uid, chatRoomQueryLimit, setNotice],
  );

  useEffect(() => {
    if (!chatRoomIdsKey) {
      setChatPreferences([]);
      return;
    }
    void loadChatPreferencesForRooms(appUser.uid, chatRoomIdsKey.split("\n"))
      .then(setChatPreferences)
      .catch(() =>
        setNotice("チャット通知設定を取得できませんでした。", "error"),
      );
  }, [appUser.uid, chatRoomIdsKey, setNotice]);

  const sendOrganizationMessage = async () => {
    if (!appUser) return;
    try {
      await sendDraft((roomId, text) =>
        sendChatTextMessage(
          roomId,
          { senderId: appUser.uid, senderName: organizationName },
          text,
        ),
      );
    } catch (error) {
      setNotice(getFirebaseErrorMessage(error), "error");
    }
  };

  const uploadOrganizationAttachment = async (file: File) => {
    if (!activeRoomId) return;
    await sendChatAttachment(
      activeRoomId,
      { senderId: appUser.uid, senderName: organizationName },
      file,
    );
  };

  const editMessage = useCallback(
    (chatMessage: ChatMessage, text: string) =>
      editChatMessage(chatMessage.roomId, chatMessage.id, text),
    [],
  );
  const loadMoreChatRooms = useCallback(
    () => setChatRoomQueryLimit((current) => current + 50),
    [],
  );

  const selectOrganizationChatRoom = useCallback(
    (roomId: string) => {
      if (roomId !== activeRoomId) {
        resetMessageWindow();
      }
      setActiveRoomId(roomId);
      const unread = notifications.filter(
        (notification) =>
          !notification.isRead &&
          notification.targetType === "chat" &&
          notification.targetId === roomId,
      );
      if (unread.length === 0) return;
      setNotifications((current) =>
        current.map((notification) =>
          unread.some((item) => item.id === notification.id)
            ? { ...notification, isRead: true }
            : notification,
        ),
      );
      void Promise.all(
        unread.map((notification) =>
          updateDoc(doc(db, "notifications", notification.id), {
            isRead: true,
            readAt: serverTimestamp(),
          }),
        ),
      ).catch((error: unknown) =>
        setNotice(getFirebaseErrorMessage(error), "error"),
      );
    },
    [activeRoomId, notifications, resetMessageWindow, setNotice],
  );

  const toggleOrganizationChatMute = async (roomId: string) => {
    const current = chatPreferences.find(
      (preference) => preference.roomId === roomId,
    );
    await setDoc(
      doc(db, "chatPreferences", `${roomId}_${appUser.uid}`),
      {
        userId: appUser.uid,
        roomId,
        muted: !current?.muted,
        updatedAt: serverTimestamp(),
      },
      { merge: true },
    );
  };

  const saveRoomMeta = async (
    room: ChatRoom,
    updates: Pick<ChatRoom, "pinnedMessage" | "organizerNotice">,
  ) => {
    await updateDoc(doc(db, "chatRooms", room.id), {
      pinnedMessage: updates.pinnedMessage ?? "",
      organizerNotice: updates.organizerNotice ?? "",
      updatedAt: serverTimestamp(),
    });
    setNotice("全体チャットのお知らせを更新しました。", "success");
  };

  const cancelManagedEvent = async (event: AizuEvent, reason: string) => {
    await updateDoc(doc(db, "events", event.id), {
      status: "cancelled",
      cancellationReason: reason.trim().slice(0, 500),
      cancelledAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    setSelectedEventId(null);
    setEventCancellationTarget(null);
    setNotice(
      "イベントを中止し、参加者への通知処理を開始しました。",
      "success",
    );
  };

  const selectManagedEvent = (eventId: string) => {
    setManagementSection("participants");
    setOverviewPoll(undefined);
    setApplicantStatusFilter("all");
    setApplicantSearch("");
    setSelectedEventId(eventId);
    showOrganizationView("participants");
  };

  const openEventListSection = (eventId: string, section: string, focusId: string) => {
    rememberEventListPosition(focusId);
    selectManagedEvent(eventId);
    setManagementSection(section);
  };

  const openManagedMessages = () => {
    const selectedRoom = selectedEventId
      ? chatRooms.find(
          (room) =>
            room.eventId === selectedEventId && room.roomType === "event",
        )
      : undefined;
    if (selectedRoom && !activeRoomId) selectOrganizationChatRoom(selectedRoom.id);
    showOrganizationView("messages");
  };

  const goToOrganizationHome = () => {
    showOrganizationView("home");
    setSelectedEventId(null);
    setEditingEventId(null);
    setActiveRoomId(null);
    setEventSearch("");
    setApplicantSearch("");
    window.scrollTo({ top: 0, behavior: preferredScrollBehavior() });
  };

  return (
    <RoleShell
      className="organization-shell"
      title={organizationName}
      subtitle="企画ダッシュボード"
      icon={<UsersRound size={19} />}
      onHome={goToOrganizationHome}
      onClose={onClose}
      onLogout={onLogout}
    >
      {notice && <NoticeBanner message={notice} tone={noticeTone} />}
      {activeView === "home" ? (
        <>
          <section className="organization-home-card">
            <div>
              <h1>イベント運営</h1>
            </div>
            <div className="organization-home-summary" aria-label="運営状況">
              <span>
                <strong>{events.length}{hasMoreManagedEvents ? "+" : ""}</strong>
                <small>登録イベント</small>
              </span>
              <span>
                <strong aria-live="polite">{pendingTotal === "error" ? "取得失敗" : pendingTotal ?? "集計中"}</strong>
                <small>全企画の確認待ち</small>
              </span>
              <span>
                <strong>{unreadChatTotal}</strong>
                <small>未読メッセージ</small>
              </span>
            </div>
          </section>
          <OrganizationNavigation
            eventCount={events.length}
            pendingApplicantCount={pendingTotal}
            unreadChatTotal={unreadChatTotal}
            onCreate={() => showOrganizationView("create")}
            onEvents={() => showOrganizationView("events")}
            onApplicants={() => showOrganizationView("participants")}
            onMessages={openManagedMessages}
            onSettings={() => showOrganizationView("settings")}
          />
          <section className="event-tool-stack" aria-labelledby="organizer-actions-title">
            <h2 id="organizer-actions-title">対応待ち</h2>
            <details className="event-tool">
              <summary>参加承認待ちのイベント（{pendingTotal === "error" ? "取得失敗" : pendingTotal ?? "集計中"}）</summary>
              {pendingApplications === "error" && <p role="alert">承認待ちを取得できませんでした。</p>}
              {!pendingApplications && <p role="status">承認待ちを集計しています。</p>}
              {pendingApplications && pendingApplications !== "error" && (
                pendingApplications.total === 0 ? <p>承認待ちの申請はありません。</p> :
                <ul>{pendingApplications.byEvent.map(({id, title, count}) => (
                  <li key={id}><button type="button" onClick={() => {
                    selectManagedEvent(id);
                    setApplicantStatusFilter("pending");
                  }}>{events.find(event => event.id === id)?.title ?? title} · {count}人</button></li>
                ))}</ul>
              )}
            </details>
            <details className="event-tool" onToggle={(e) => setAnswersQueueOpen(e.currentTarget.open)}>
              <summary>追加アンケートの未回答を確認</summary>
              <p>公開中のイベントを{workloadEvents.length}件集計しています。</p>
              {workloadEvents.length === 0 && <p>確認できる公開中イベントはありません。</p>}
              {workloadEvents.length > 0 && !relevantWorkload && <p>集計中…</p>}
              {Boolean(relevantWorkload?.errors) && <p role="alert">一部の回答状況を取得できませんでした。</p>}
              {relevantWorkload && relevantWorkload.errors === 0 &&
                !relevantWorkload.polls.some((poll) => poll.answered < poll.total) &&
                <p>表示範囲に未回答のアンケートはありません。</p>}
              {relevantWorkload?.polls.filter(poll => poll.answered < poll.total).map(poll => (
                <button key={`${poll.eventId}:${poll.id}`} type="button" onClick={() => {
                  selectManagedEvent(poll.eventId);
                  openOverviewPoll(poll.id);
                }}>{poll.eventTitle} · {poll.title} · 未回答 {poll.total - poll.answered}人 · 締切 {
                  new Date(poll.deadline).toLocaleString("ja-JP", {timeZone: "Asia/Tokyo"})
                }</button>
              ))}
              {(publishedWorkloadEvents.length > workloadLimit || hasMoreManagedEvents) &&
                <button type="button" onClick={() => {
                  setWorkloadLimit(n => n + 10);
                  if (hasMoreManagedEvents) setEventQueryLimit(n => n + 50);
                }}>他のイベントの未回答を確認</button>}
            </details>
            <OrganizerTaskQueue
              events={publishedWorkloadEvents}
              hasMoreEvents={hasMoreManagedEvents}
              onMoreEvents={() => setEventQueryLimit(n => n + 50)}
              refreshKey={taskRefresh}
              onInquiry={(eventId, threadId) => setOpenedTaskInquiry({eventId, threadId})}
              onCheckIn={eventId => {
                selectManagedEvent(eventId);
                setManagementSection("checkin");
              }}
            />
            <details className="event-tool" onToggle={event => {
              setInquiryOpen(event.currentTarget.open);
              if (!event.currentTarget.open) setInquiryLimit(25);
            }}>
              <summary>個別問い合わせ（未読 {inquiryCount ?? "…"} 件）</summary>
              {inquiryOpen && inquiryNotifications.map((item) => (
                <div key={item.id} className="event-tool-row">
                  <button type="button" onClick={() => setOpenedInquiry(item)}>
                    {item.eventTitle ?? events.find((event) => event.id === item.targetId)?.title ?? item.title}
                    {" · "}{item.createdAt?.toDate().toLocaleString("ja-JP", {timeZone: "Asia/Tokyo"})}
                  </button>
                  <button type="button" onClick={() => void markInquiryRead(item)}>既読にする</button>
                </div>
              ))}
              {inquiryOpen && (inquiryCount ?? 0) > inquiryLimit &&
                <button type="button" onClick={() => setInquiryLimit(n => n + 25)}>古い未読をさらに表示</button>}
            </details>
          </section>
          <details className="event-tool">
            <summary>はじめてのイベント運営</summary>
            {events.length === 0 ? <p>企画を作成するところから始めましょう。</p> :
              publishedWorkloadEvents.length === 0 ? <p>公開前の企画は、イベント一覧で審査状況を確認できます。</p> :
              <p>{typeof pendingTotal === "number" && pendingTotal > 0
                ? `参加承認待ちが${pendingTotal}件あります。企画を選んで確認してください。`
                : "公開中の企画は、募集リンクの共有や開催前の連絡に進めます。"}</p>}
            <ol>
              <li><button type="button" onClick={() => showOrganizationView("create")}>日時と申込内容を入力し、企画を申請</button></li>
              <li><button type="button" onClick={() => showOrganizationView("events")}>公開後、イベント一覧から募集リンクを共有</button></li>
              <li><button type="button" onClick={() => showOrganizationView("participants")}>参加申請を承認</button></li>
              <li><button type="button" onClick={openManagedMessages}>開催前に参加者へ連絡</button></li>
              <li><button type="button" onClick={() => {
                showOrganizationView("participants");
                setManagementSection("checkin");
              }}>当日のQR受付と出欠管理</button></li>
            </ol>
          </details>
          <StaffAssignments uid={appUser.uid} onEdit={editManagedEvent} onChat={eventId=>{
            selectOrganizationChatRoom("event_"+eventId);showOrganizationView("messages");
          }}/>
        </>
      ) : (
        <header className="organization-page-heading">
          <button
            className="secondary-action compact-action"
            type="button"
            onClick={() => showOrganizationView("home")}
          >
            <ChevronLeft size={16} />
            団体ホーム
          </button>
          {activeView === "participants" && returnToEventList && (
            <button className="secondary-action compact-action" type="button"
              onClick={() => showOrganizationView("events")}>イベント一覧へ戻る</button>
          )}
          <div>
            <p className="eyebrow">イベント運営</p>
            <h1>
              {activeView === "create"
                ? editingEventId
                  ? "イベントを編集"
                  : "企画を作成"
                : activeView === "events"
                  ? "イベント管理"
                  : activeView === "participants"
                    ? "参加者管理"
                    : activeView === "messages"
                      ? "全体チャット"
                      : "設定"}
            </h1>
          </div>
        </header>
      )}
      {(activeView === "create" || activeView === "events") && (
        <div className="role-grid organization-workspace-grid">
          {activeView === "create" && (
            <OrganizationEventForm editor={editor} setNotice={setNotice} />
          )}
          {activeView === "events" && (
            <section className="role-card event-list-card">
              <div className="role-card-head">
                <div>
                  <p className="eyebrow">イベント一覧</p>
                  <h2>登録したイベント</h2>
                </div>
                <strong>{events.length}件</strong>
              </div>
              <div className="management-filter-bar">
                <div className="conversation-search">
                  <Search size={14} />
                  <input
                    aria-label="企画したイベントを検索"
                    value={eventSearch}
                    placeholder="イベント名・場所を検索"
                    onChange={(event) => {
                      setEventSearch(event.target.value);
                      resetEventPage();
                    }}
                  />
                </div>
                <select
                  aria-label="イベント状態で絞り込む"
                  value={eventStatusFilter}
                  onChange={(event) => {
                    setEventStatusFilter(
                      event.target.value as "all" | AizuEvent["status"],
                    );
                    resetEventPage();
                  }}
                >
                  <option value="all">すべての状態</option>
                  <option value="published">公開中</option>
                  <option value="pending_review">審査中</option>
                  <option value="revision_required">修正依頼</option>
                  <option value="cancelled">中止</option>
                  <option value="unpublished">非公開</option>
                </select>
                <select
                  aria-label="イベントを並び替える"
                  value={eventSort}
                  onChange={(event) => {
                    setEventSort(event.target.value as "date" | "newest");
                    resetEventPage();
                  }}
                >
                  <option value="date">開催が近い順</option>
                  <option value="newest">作成が新しい順</option>
                </select>
              </div>
              <div
                className="role-list managed-event-list"
                ref={eventListRef}
                role="region"
                aria-label="企画したイベント"
                tabIndex={-1}
              >
                {visibleEvents.length === 0 ? (
                  <EmptyRoleState
                    text={
                      eventSearch || eventStatusFilter !== "all"
                        ? "条件に一致する企画はありません。"
                        : "まだ企画はありません。"
                    }
                  />
                ) : (
                  pagedEvents.map((event) => {
                    const counts = Array.isArray(eventCounts) ? eventCounts.find(row => row.id === event.id) : undefined;
                    const rosterId = `event-list-roster-${event.id}`;
                    const contactId = `event-list-contact-${event.id}`;
                    const checkInId = `event-list-checkin-${event.id}`;
                    const full = counts && event.capacity && event.status === "published" &&
                      counts.confirmed + counts.pending >= event.capacity;
                    return (
                      <div className="managed-event-row" key={event.id}>
                        <button
                          className={`role-list-item ${selectedEventId === event.id ? "active" : ""}`}
                          type="button"
                          id={rosterId}
                          onClick={() => openEventListSection(event.id, "participants", rosterId)}
                        >
                          <span>
                            <strong>{event.title}</strong>
                            <small>
                              {event.startAtLabel}{event.endAtLabel && ` 〜 ${event.endAtLabel}`} · {event.location}
                            </small>
                            <small>
                              定員 {event.capacity ? `${event.capacity}人` : "未設定"}
                              {counts ? ` · 参加確定・出欠 ${counts.confirmed}人 · 確認待ち ${counts.pending}人${full ? " · 満員" : ""}`
                                : eventCounts !== undefined ? " · 申込状況を取得できませんでした" : " · 申込状況を確認中"}
                            </small>
                          </span>
                          {proposals[event.id] && <small>
                            {proposals[event.id]?.status === "revision_required"
                              ? "変更案の修正依頼　" + proposals[event.id]?.revisionReason
                              : "変更案を審査中"}
                          </small>}
                          <em className={`status-label ${event.status}`}>
                            {event.status === "published"
                              ? "公開中"
                              : event.status === "pending_review"
                                ? "審査中"
                                : event.status === "revision_required"
                                  ? "修正依頼"
                                  : event.status === "cancelled"
                                    ? "中止"
                                    : "非公開"}
                          </em>
                          <span className="managed-event-open-label">
                            <UsersRound size={14} />
                            参加者を見る
                          </span>
                        </button>
                        <div className="managed-event-actions">
                          <RecruitmentLink event={event} />
                          {event.status === "published" && (
                            <>
                              <button id={contactId} type="button"
                                onClick={() => openEventListSection(event.id, "contact", contactId)}>連絡へ</button>
                              <button id={checkInId} type="button"
                                onClick={() => openEventListSection(event.id, "checkin", checkInId)}>受付へ</button>
                            </>
                          )}

                          <button
                            type="button"
                            onClick={() => duplicateEvent(event)}
                          >
                            <Plus size={13} />
                            複製
                          </button>
                          {[
                            "pending_review",
                            "published",
                            "revision_required",
                            "unpublished",
                          ].includes(event.status) && (
                            <button
                              type="button"
                              onClick={() => void editManagedEvent(event.id)}
                            >
                              <Settings size={13} />
                              編集
                            </button>
                          )}
                          {[
                            "published",
                            "pending_review",
                            "revision_required",
                          ].includes(event.status) && (
                            <button
                              className="danger-text"
                              type="button"
                              onClick={() => setEventCancellationTarget(event)}
                            >
                              <X size={13} />
                              中止
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
              {eventPageCount > 1 && (
                <nav
                  className="managed-event-pagination"
                  aria-label="企画したイベントのページ切り替え"
                >
                  <button
                    type="button"
                    aria-label="前のページ"
                    disabled={eventPage === 1}
                    onClick={() => changeEventPage(eventPage - 1)}
                  >
                    <ChevronLeft size={18} />
                    前へ
                  </button>
                  <span role="status" aria-live="polite" aria-atomic="true">
                    <strong>
                      {eventPage} / {eventPageCount}
                    </strong>
                    <small>
                      {eventPageStart + 1}–
                      {Math.min(
                        eventPageStart + MANAGED_EVENTS_PER_PAGE,
                        visibleEvents.length,
                      )}
                      件 / {visibleEvents.length}件
                    </small>
                  </span>
                  <button
                    type="button"
                    aria-label="次のページ"
                    disabled={eventPage === eventPageCount}
                    onClick={() => changeEventPage(eventPage + 1)}
                  >
                    次へ
                    <ChevronRight size={18} />
                  </button>
                </nav>
              )}
              {hasMoreManagedEvents && (
                <button
                  className="secondary-action"
                  type="button"
                  onClick={() => setEventQueryLimit((current) => current + 50)}
                >
                  過去のイベントをさらに50件読み込む
                </button>
              )}
            </section>
          )}
        </div>
      )}
      {isEventImageReviewOpen &&
        eventImageSourcePreview &&
        eventImageSourceFile && (
          <ImageCropDialog
            title="イベント写真の範囲を調整"
            imageUrl={eventImageSourcePreview}
            imageFile={eventImageSourceFile}
            alt="イベント写真の確認用プレビュー"
            aspect={16 / 9}
            maxOutputWidth={1920}
            onCancel={() => {
              setIsEventImageReviewOpen(false);
              if (!eventImageFile) {
                revokeObjectUrl(eventImageSourcePreview);
                setEventImageSourceFile(null);
                setEventImageSourcePreview(null);
                setEventImageInputKey((current) => current + 1);
              }
            }}
            onConfirm={(file, previewUrl) => {
              if (eventImagePreview !== eventImageSourcePreview) {
                revokeObjectUrl(eventImagePreview);
              }
              setEventImageFile(file);
              setEventImagePreview(previewUrl);
              setIsEventImageReviewOpen(false);
            }}
          />
        )}
      {isEventPreviewOpen && (
        <EventDrawer
          event={buildPreviewEvent()}
          applied={false}
          isLoading={false}
          previewMode
          onApply={() => undefined}
          onReport={() => undefined}
          onClose={() => setIsEventPreviewOpen(false)}
        />
      )}
      {activeView === "participants" && !selectedEventId && (
        <section className="role-card organization-event-picker">
          <div className="role-card-head">
            <div>
              <p className="eyebrow">参加者管理</p>
              <h2>イベントを選択</h2>
              <small>
                参加申請・出欠・活動報告を管理するイベントを選んでください。
              </small>
            </div>
            <UsersRound size={20} />
          </div>
          {events.length === 0 ? (
            <EmptyRoleState text="参加者を管理できるイベントはまだありません。" />
          ) : (
            <div className="organization-event-picker-list">
              {events.map((event) => (
                <button
                  type="button"
                  key={event.id}
                  onClick={() => {
                    const section = managementSection;
                    selectManagedEvent(event.id);
                    if (section === "checkin") setManagementSection(section);
                  }}
                >
                  <span>
                    <strong>{event.title}</strong>
                    <small>
                      {event.startAtLabel} · {event.location}
                    </small>
                  </span>
                  <ChevronRight size={17} />
                </button>
              ))}
            </div>
          )}
        </section>
      )}
      {activeView === "participants" && selectedEventId && (
        <section className="role-card applicant-card">
          <div className="role-card-head">
            <div>
              <p className="eyebrow">イベント管理</p>
              <h2>{{overview: "概要", participants: "参加者一覧", contact: "参加者への連絡",
                answers: "追加アンケートと回答", checkin: "当日の受付", report: "活動報告"}[managementSection]}</h2>
              {selectedEvent && <small>
                {selectedEvent.title} · {selectedEvent.startAtLabel}
                {selectedEvent.endAtLabel && ` 〜 ${selectedEvent.endAtLabel}`}
              </small>}
            </div>
            <div className="row-actions">
              <button
                className="muted"
                type="button"
                onClick={() => setSelectedEventId(null)}
              >
                イベントを変更
              </button>
              {selectedEvent && managementSection === "participants" && <ParticipantReport key={selectedEvent.id} event={selectedEvent} applications={applications}
                filtered={filteredApplications} filterLabel={applicantFilterLabel} ready={Array.isArray(applicantData)} setNotice={setNotice} />}
              {selectedEvent?.status === "revision_required" && (
                <button
                  type="button"
                  onClick={() => {
                    if (selectedEvent) void editManagedEvent(selectedEvent.id);
                  }}
                >
                  編集する
                </button>
              )}
            </div>
          </div>
          {selectedEvent && proposals[selectedEvent.id]?.revisionReason && (
            <p className="revision-reason-banner">変更案の修正依頼　{proposals[selectedEvent.id]?.revisionReason}</p>
          )}
          {selectedEvent?.revisionReason && (
            <div className="revision-reason-banner">
              <Flag size={16} />
              <span>
                <strong>管理者からの修正依頼</strong>
                <small>{selectedEvent.revisionReason}</small>
              </span>
            </div>
          )}
          <nav className="management-sections" aria-label="イベント管理">
            {([
              ["overview", "概要"], ["participants", "参加者"], ["contact", "連絡"],
              ["answers", "回答"], ["checkin", "受付"], ["report", "活動報告"],
            ] as const).map(([section, label]) => (
              <button key={section} type="button" aria-pressed={managementSection === section}
                onClick={() => setManagementSection(section)}>{label}</button>
            ))}
          </nav>
          {phaseAction && phaseAction.section !== managementSection && (
            <button className="secondary-action management-next-action" type="button"
              onClick={() => setManagementSection(phaseAction.section)}>{phaseAction.label}</button>
          )}
          <div hidden={managementSection !== "overview"}>
            {selectedEvent && (
              <div className="event-tool">
                <h3>{selectedEvent.title}</h3>
                <p>{selectedEvent.startAtLabel} · {selectedEvent.location}</p>
                <p>参加確定 {applicantMetrics.confirmed}人 · 確認待ち {applicantMetrics.pending}人</p>
                <p>定員 {selectedEvent.capacity ?? "未設定"} · {selectedEvent.status === "published" ? "公開中" : "公開前・公開停止"}</p>
                {selectedEvent.status === "published" && !relevantWorkload && <p role="status">回答状況を集計中です。</p>}
                {!!relevantWorkload?.errors && <p role="alert">回答状況を取得できませんでした。</p>}
                {relevantWorkload?.polls.map(poll => (
                  <button key={poll.id} type="button" onClick={() => {
                    openOverviewPoll(poll.id);
                  }}>{poll.title} · 回答 {poll.answered}/{poll.total}人</button>
                ))}
                <EventDeliveryHistory key={selectedEvent.id} eventId={selectedEvent.id}
                  onOpenPoll={selectedEvent.status === "published" ? openOverviewPoll : undefined}
                  onOpenRecruitment={selectedEvent.status === "published" ? () => setManagementSection("answers") : undefined}/>
                <RecruitmentLink event={selectedEvent}/>

              </div>
            )}
          </div>
          <div hidden={managementSection !== "checkin"}>
            {selectedEvent && (
              <OrganizerCheckIn
                key={selectedEvent.id}
                event={selectedEvent}
                now={managementTime}
                onClockChange={() => setManagementTime(Date.now())}
                onManageAttendance={() => setManagementSection("participants")}
                setNotice={setNotice}
              />
            )}
          </div>
          <div hidden={managementSection !== "participants"}>
          <div className="applicant-metrics">
            <span>
              <strong>{applicantMetrics.total}</strong>
              <small>申請</small>
            </span>
            <span>
              <strong>{applicantMetrics.pending}</strong>
              <small>確認待ち</small>
            </span>
            <span>
              <strong>{applicantMetrics.waitlisted}</strong>
              <small>キャンセル待ち</small>
            </span>
            <span>
              <strong>{applicantMetrics.confirmed}</strong>
              <small>参加確定</small>
            </span>
            <span>
              <strong>{applicantMetrics.attended}</strong>
              <small>出席</small>
            </span>
            <span>
              <strong>{applicantMetrics.absent}</strong>
              <small>欠席</small>
            </span>
          </div>
          <div className="participant-toolbar">
            <div className="conversation-search">
              <Search size={14} />
              <input
                aria-label="参加者を検索"
                value={applicantSearch}
                placeholder="名前・配慮事項・メモを検索"
                onChange={(event) => setApplicantSearch(event.target.value)}
              />
            </div>
            <select
              aria-label="参加状態で絞り込む"
              value={applicantStatusFilter}
              onChange={(event) =>
                setApplicantStatusFilter(
                  event.target.value as "all" | EventApplication["status"],
                )
              }
            >
              <option value="all">すべての状態</option>
              <option value="pending">確認待ち</option>
              <option value="waitlisted">キャンセル待ち</option>
              <option value="confirmed">参加確定</option>
              <option value="attended">出席済み</option>
              <option value="absent">欠席</option>
              <option value="rejected">見送り</option>
              <option value="cancelled">キャンセル</option>
            </select>
            <div className="row-actions">
              <button type="button" disabled={!pendingIds.length||bulkBusy} onClick={()=>
                setSelectedApplicantIds(pendingIds.every(id=>selectedApplicantIds.includes(id))?[]:pendingIds)
              }>{pendingIds.length>0&&pendingIds.every(id=>selectedApplicantIds.includes(id))?
                "確認待ちの選択を解除":"確認待ちをすべて選択"}（絞り込み全件 {pendingIds.length}人）</button>
              <button
                className="primary-action"
                type="button"
                disabled={!selectedEvent||selectedApplicantIds.length===0||bulkBusy}
                onClick={()=>selectedEvent&&setBulkTarget({
                  eventId:selectedEvent.id,title:selectedEvent.title,ids:[...selectedApplicantIds],
                  scope:`${applicantSearch||"検索指定なし"}・${applicantStatusFilter==="all"?"全状態":applicationStatusLabel(applicantStatusFilter)}`
                })}
              >
                <Check size={14} />
                選択を承認
              </button>
              <button
                type="button"
                disabled={
                  selectedApplicantIds.length === 0 || !attendanceWindowOpen
                }
                aria-describedby={
                  attendanceWindowOpen
                    ? undefined
                    : "attendance-availability-note"
                }
                title={
                  attendanceWindowOpen
                    ? undefined
                    : "出席の確定は開催3時間前から行えます"
                }
                onClick={() =>
                  void bulkUpdateApplications("attended").catch((error) =>
                    setNotice(getFirebaseErrorMessage(error), "error"),
                  )
                }
              >
                <ShieldCheck size={14} />
                選択を出席
              </button>
            </div>
          </div>
          {!attendanceWindowOpen && (
            <p
              className="attendance-availability-note"
              id="attendance-availability-note"
            >
              出席・欠席の確定は、公開中のイベントで開催3時間前から操作できます。
            </p>
          )}
          {!Array.isArray(applicantData) ? (
            <p role="status">{applicantData === "error" ? "参加者情報を取得できませんでした。" : "参加者情報を確認中…"}</p>
          ) : visibleApplications.length === 0 ? (
            <EmptyRoleState text={applications.length === 0 ? "この活動にはまだ参加申請がありません。" : "条件に合う参加申請はありません。"} />
          ) : (
            <div className="applicant-list">
              {visibleApplications.map((application) => (
                <article className="applicant-row" key={application.id}>
                  <div className="applicant-card-head">
                    <label className="applicant-select">
                      <input
                        type="checkbox"
                        aria-label={`${application.studentName}さんを選択`}
                        checked={selectedApplicantIds.includes(application.id)}
                        onChange={(event) =>
                          setSelectedApplicantIds((current) =>
                            event.target.checked
                              ? [...current, application.id]
                              : current.filter((id) => id !== application.id),
                          )
                        }
                      />
                    </label>
                    <div className="applicant-avatar">
                      {application.studentProfileImageUrl ? (
                        <img
                          src={application.studentProfileImageUrl}
                          alt={`${application.studentName}さんのプロフィール画像`}
                        />
                      ) : (
                        <UserRound size={18} />
                      )}
                    </div>
                    <div>
                      <strong>{application.studentName}</strong>
                      {application.latestChangeImportant&&<small>{
                        application.changeResponse==="continue"?"変更後も参加":
                        application.changeResponse==="decline"?"変更により辞退":
                        ["pending","waitlisted","confirmed"].includes(application.status) &&
                          selectedEvent?.status === "published" && (selectedEvent.startAt?.toMillis() ?? 0) > Date.now()
                          ? "変更への回答待ち" : "変更への回答受付終了"
                      }</small>}
                      <small>
                        {applicationStatusLabel(application.status)}
                        {application.waitlistPosition
                          ? ` ${application.waitlistPosition}番目`
                          : ""}
                      </small>
                    </div>
                  </div>
                  <div className="applicant-main">
                    {application.participantMessage && (
                      <p>{application.participantMessage}</p>
                    )}
                    {(application.answers ?? []).map((answer) => (
                      <span
                        className="participant-answer"
                        key={answer.questionId}
                      >
                        <strong>{answer.label}:</strong>{" "}
                        {typeof answer.value === "boolean"
                          ? answer.value
                            ? "はい"
                            : "いいえ"
                          : answer.value}
                      </span>
                    ))}
                    {application.accessibilityNeeds && (
                      <span className="participant-sensitive-note">
                        <ShieldCheck size={13} />
                        必要な配慮: {application.accessibilityNeeds}
                      </span>
                    )}
                    {application.emergencyContact && (
                      <span className="participant-sensitive-note">
                        緊急連絡: {application.emergencyContact}
                      </span>
                    )}
                    <input
                      className="organizer-note-input"
                      aria-label={`${application.studentName}さんの運営メモ`}
                      defaultValue={application.organizerNote ?? ""}
                      maxLength={500}
                      placeholder="運営メモ（主催者のみ）"
                      onBlur={(event) => {
                        if (
                          event.currentTarget.value.trim() ===
                          (application.organizerNote ?? "")
                        ) {
                          return;
                        }
                        void saveOrganizerNote(
                          application,
                          event.currentTarget.value,
                        ).catch((error) =>
                          setNotice(getFirebaseErrorMessage(error), "error"),
                        );
                      }}
                    />
                  </div>
                  <div className="row-actions">
                    {application.status === "pending" && (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            void updateApplicationStatus(
                              application,
                              "confirmed",
                            )
                          }
                        >
                          承認
                        </button>
                        <button
                          className="muted"
                          type="button"
                          onClick={() =>
                            setPendingApplicationUpdate({
                              application,
                              status: "rejected",
                            })
                          }
                        >
                          見送り
                        </button>
                      </>
                    )}
                    {application.status === "waitlisted" && (
                      <button
                        className="muted"
                        type="button"
                        onClick={() =>
                          setPendingApplicationUpdate({
                            application,
                            status: "rejected",
                          })
                        }
                      >
                        見送り
                      </button>
                    )}
                    {application.status === "confirmed" && (
                      <>
                        <button
                          type="button"
                          disabled={!attendanceWindowOpen}
                          aria-describedby={
                            attendanceWindowOpen
                              ? undefined
                              : "attendance-availability-note"
                          }
                          title={
                            attendanceWindowOpen
                              ? undefined
                              : "出席の確定は開催3時間前から行えます"
                          }
                          onClick={() =>
                            void updateApplicationStatus(
                              application,
                              "attended",
                            )
                          }
                        >
                          出席にする
                        </button>
                        <button
                          className="muted"
                          type="button"
                          disabled={!attendanceWindowOpen}
                          aria-describedby={
                            attendanceWindowOpen
                              ? undefined
                              : "attendance-availability-note"
                          }
                          title={
                            attendanceWindowOpen
                              ? undefined
                              : "欠席の確定は開催3時間前から行えます"
                          }
                          onClick={() =>
                            setPendingApplicationUpdate({
                              application,
                              status: "absent",
                            })
                          }
                        >
                          欠席にする
                        </button>
                      </>
                    )}
                    {application.status === "attended" && <em>活動実績済み</em>}
                  </div>
                </article>
              ))}
            </div>
          )}
          {hasMoreParticipants && (
            <button
              className="secondary-action"
              type="button"
              onClick={() =>
                setParticipantQueryLimit((current) => current + 50)
              }
            >
              参加者をさらに50件読み込む
            </button>
          )}
          </div>
          <div hidden={managementSection !== "contact"}>
          {selectedEvent?.status==="published"&&<div className="event-tool"><EventContactButton eventId={selectedEvent.id} manager label="対象別のお知らせ・問い合わせ"/></div>}
          </div>
          <div hidden={managementSection !== "overview"}>
          {selectedEvent&&<StaffManager key={"staff:" + selectedEvent.id} eventId={selectedEvent.id}/>}
          {selectedEvent&&<EventSeries key={"series:" + selectedEvent.id} event={selectedEvent}/>}
          </div>
          <div hidden={managementSection !== "answers"}>
          {selectedEvent?.status==="published"&&<EventQuestionnaires key={"questionnaires:" + selectedEvent.id} eventId={selectedEvent.id} owner previous={events} selectedId={overviewPoll?.id} selectionVisit={overviewPollVisit}/>}
          {selectedEvent && (
            <EventSurveyResults
              key={"survey:" + selectedEvent.id}
              eventId={selectedEvent.id}
            />
          )}
          </div>
          <div hidden={managementSection !== "report"}>
            {selectedEvent && (
              <EventReportEditor
                key={selectedEvent.id}
                report={report}
                onPublish={() => report.publish(selectedEvent, applications)}
              />
            )}
          </div>
        </section>
      )}
      {activeView === "messages" && (
        <div className="organization-messages-section">
          <MessagesTab
            rooms={chatRooms}
            hasMoreRooms={hasMoreChatRooms}
            activeRoomId={activeRoomId}
            messages={chatMessages}
            hasOlderMessages={hasOlderChatMessages}
            onLoadOlder={loadOlderMessages}
            draft={messageDraft}
            unreadCounts={unreadChatCounts}
            readReceipts={chatReadReceipts}
            mutedRoomIds={mutedChatRoomIds}
            onSelectRoom={selectOrganizationChatRoom}
            onCloseRoom={() => setActiveRoomId(null)}
            onLoadMoreRooms={loadMoreChatRooms}
            onToggleMute={(roomId) =>
              void toggleOrganizationChatMute(roomId).catch((error) =>
                setNotice(getFirebaseErrorMessage(error), "error"),
              )
            }
            onDraftChange={setMessageDraft}
            onSend={() => void sendOrganizationMessage()}
            onUploadAttachment={async (file) => {
              try {
                await uploadOrganizationAttachment(file);
              } catch (error) {
                setNotice(getFirebaseErrorMessage(error), "error");
              }
            }}
            onSaveRoomMeta={saveRoomMeta}
            onEditMessage={editMessage}
            onDeleteMessage={(chatMessage) =>
              deleteChatMessage(
                chatMessage.roomId,
                chatMessage.id,
              )
            }
            currentUserId={appUser.uid}
            currentUserRole="organization"
            onOpenEvent={selectManagedEvent}
          />
          {hasMoreNotifications && (
            <button
              type="button"
              className="secondary-button"
              onClick={() =>
                setNotificationQueryLimit((current) => current + 50)
              }
            >
              過去の通知を読み込む
            </button>
          )}
        </div>
      )}
      {activeView === "settings" && (
        <section className="organization-settings-page">
          <div className="role-card">
            <div className="role-card-head">
              <div>
                <p className="eyebrow">アカウント設定</p>
                <h2>団体アカウント</h2>
                <small>退会やデータ削除に関する操作を行えます。</small>
              </div>
              <Settings size={20} />
            </div>
            <AccountDeletionPanel
              request={accountDeletionRequest}
              onRequest={onRequestAccountDeletion}
              onCancel={onCancelAccountDeletion}
            />
          </div>
        </section>
      )}
      {openedTaskInquiry && (
        <EventContacts key={`task:${openedTaskInquiry.eventId}:${openedTaskInquiry.threadId}`}
          eventId={openedTaskInquiry.eventId} initialThread={openedTaskInquiry.threadId}
          manager start="inquiries" onClose={() => {
            setOpenedTaskInquiry(undefined);
            refreshTasks(value => value + 1);
          }}/>
      )}
      {openedInquiry?.targetId && (
        <EventContacts
          key={openedInquiry.id}
          eventId={openedInquiry.targetId}
          manager
          start="inquiries"
          initialThread={openedInquiry.inquiryThreadId}
          messageId={openedInquiry.inquiryMessageId ?? openedInquiry.id.match(/^inquiry_([a-f0-9]{48})$/)?.[1]}
          onThreadViewed={(thread) => {
            if (thread === openedInquiry.inquiryThreadId &&
              inquiryNotifications.some((item) => item.id === openedInquiry.id)) {
              void markInquiryRead(openedInquiry);
            }
          }}
          onClose={() => { setOpenedInquiry(null); refreshTasks(value => value + 1); }}
        />
      )}
      {bulkTarget&&<ConfirmDialog title="選択した申請を承認しますか？"
        description={`「${bulkTarget.title}」の ${bulkTarget.ids.length} 人を処理します。絞り込み条件は ${bulkTarget.scope} です。`}
        confirmLabel="承認する" onClose={()=>setBulkTarget(null)} onConfirm={()=>{
          const {ids,eventId}=bulkTarget;
          setBulkTarget(null);
          void bulkUpdateApplications("confirmed",ids,eventId);
        }}/>}
      {pendingApplicationUpdate && (
        <ConfirmDialog
          title={
            pendingApplicationUpdate.status === "rejected"
              ? "参加申請を見送りますか？"
              : "欠席として記録しますか？"
          }
          description={`${pendingApplicationUpdate.application.studentName}さんの「${pendingApplicationUpdate.application.eventTitle}」への参加状態を更新します。`}
          confirmLabel={
            pendingApplicationUpdate.status === "rejected"
              ? "見送る"
              : "欠席にする"
          }
          danger
          onClose={() => setPendingApplicationUpdate(null)}
          onConfirm={() => {
            const { application, status } = pendingApplicationUpdate;
            setPendingApplicationUpdate(null);
            void updateApplicationStatus(application, status);
          }}
        />
      )}
      {eventCancellationTarget && (
        <ActionReasonDialog
          title="イベントを中止"
          description={`「${eventCancellationTarget.title}」を中止し、参加者へ通知します。`}
          label="中止理由"
          placeholder="参加者に伝わる具体的な理由を入力してください"
          confirmLabel="イベントを中止する"
          danger
          onClose={() => setEventCancellationTarget(null)}
          onConfirm={(reason) =>
            void cancelManagedEvent(eventCancellationTarget, reason).catch(
              (error) => setNotice(getFirebaseErrorMessage(error), "error"),
            )
          }
        />
      )}
    </RoleShell>
  );
}
