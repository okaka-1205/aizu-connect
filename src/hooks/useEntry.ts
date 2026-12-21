import { useEffect, useEffectEvent, useRef, useState } from "react";
import {
  collection, doc, getDocFromServer, getDocsFromServer, onSnapshot,
  query, where, type DocumentReference,
} from "firebase/firestore";
import { db } from "../lib/firebase";
import { parseEntry, clearEntry, checkInWindow, retryableEntryError } from "../lib/entryLinks";
import type {
  AizuEvent,
  EventApplication,
  NotificationItem,
  SetNotice,
  Tab,
} from "../types/domain";

export type Arrival = { application: EventApplication; code?: string; notificationId?:string };

export function useEntry(
  uid: string | null,
  actions: {
    openEvent: (event: AizuEvent) => void;
    setTab: (tab: Tab) => void;
    notice: SetNotice;
    openNotice: (item: NotificationItem) => boolean;
  },
) {
  const [target, setTarget] = useState<Arrival | null>(null);
  const pending = useRef<{owner:string; entry:NonNullable<ReturnType<typeof parseEntry>>} | null>(null);
  const [attempt, retry] = useState(0);
  const [failed, setFailed] = useState(false);
  const getActions = useEffectEvent(() => actions);
  useEffect(() => {
    if (pending.current && pending.current.owner !== uid) {
      pending.current = null;
      setFailed(false);
    }
    if (!uid) {
      setTarget(null);
      return;
    }
    const entry = pending.current?.entry ?? parseEntry(new URLSearchParams(location.search));
    if (!entry) return;
    pending.current = {owner:uid, entry};
    clearEntry();
    const notificationId = entry.kind === "notification" ? entry.id : undefined;
    let ignore = false;
    let unsubscribe: (() => void) | undefined;
    const showApplication = (
      ref: DocumentReference, application: EventApplication, code?: string,
    ) => {
      pending.current = null;
      setTarget({ application, code, notificationId });
      getActions().setTab("activity");
      unsubscribe = onSnapshot(
        ref,
        (snap) => {
          if (ignore) return;
          if (!snap.exists() || snap.data().studentId !== uid) {
            setTarget(null);
            return;
          }
          setTarget({
            application: { ...snap.data(), id: snap.id } as EventApplication, notificationId,
            code: snap.data().status === "confirmed" ? code : undefined,
          });
        },
        () => {
          if (!ignore) setTarget(null);
        },
      );
    };
    const resolve = async () => {
      if (entry.kind === "invalid") throw Error();
      if (entry.kind === "join") {
        const records = await getDocsFromServer(query(
          collection(db, "eventApplications"),
          where("studentId", "==", uid),
          where("eventId", "==", entry.eventId),
        ));
        if (ignore) return;
        const existing = records.docs.find(record => record.id === entry.eventId + "_" + uid) ?? records.docs[0];
        if (existing) {
          showApplication(existing.ref, { ...existing.data(), id: existing.id } as EventApplication);
          return;
        }
        const snapshot = await getDocFromServer(
          doc(db, "events", entry.eventId),
        );
        if (ignore) return;
        if (snapshot.data()?.status !== "published") throw Error();
        pending.current = null;
        getActions().openEvent({
          ...snapshot.data(),
          id: snapshot.id,
        } as AizuEvent);
        return;
      }
      let id: string;
      if (entry.kind === "notification") {
        const n = await getDocFromServer(doc(db, "notifications", entry.id));
        if (ignore) return;
        if (n.data()?.recipientId !== uid) throw Error();
        const item = { ...n.data(), id: n.id } as NotificationItem;
        if (getActions().openNotice(item)) {
          pending.current = null;
          return;
        }
        if (item.targetType !== "application" || !item.targetId) throw Error();
        id = item.targetId;
      } else id = entry.eventId + "_" + uid;
      const ref = doc(db, "eventApplications", id);
      const snapshot = await getDocFromServer(ref);
      if (ignore) return;
      const application = { ...snapshot.data(), id } as EventApplication;
      if (application.studentId !== uid) throw Error();
      let code: string | undefined;
      let notice = "";
      if (entry.kind === "checkIn") {
        if (application.eventId !== entry.eventId) throw Error();
        if (application.status === "attended")
          notice = "このイベントは受付済みです。参加履歴をご確認ください。";
        else if (application.status !== "confirmed")
          notice = "参加確定後に受付できます。参加状況をご確認ください。";
        else {
          const event = (
            await getDocFromServer(doc(db, "events", entry.eventId))
          ).data();
          if (ignore) return;
          if (event?.status !== "published") throw Error();
          if (
            checkInWindow(
              event.startAt?.toMillis(),
              event.endAt?.toMillis(),
              Date.now(),
            )
          )
            code = entry.code;
          else
            notice =
              "受付時間外です。開始3時間前から終了24時間後までに受付してください。";
        }
      }
      showApplication(ref, application, code);
      if (notice) getActions().notice(notice, "info");
    };
    void resolve().catch(error => {
      if (ignore) return;
      if (retryableEntryError(error, navigator.onLine)) {
        setFailed(true);
        return;
      }
      pending.current = null;
      getActions().notice(
        entry.kind === "join"
          ? "募集ページを開けません。公開状況とリンクをご確認ください。"
          : entry.kind === "notification"
            ? "この通知を表示できません。ログイン中のアカウントをご確認ください。"
            : "受付情報を確認できません。参加したアカウントとQRコードをご確認ください。",
        "error",
      );
    });
    return () => {
      ignore = true;
      unsubscribe?.();
    };
  }, [uid, attempt]);
  return {
    openApplicationNotice: (id:string) => {
      if (!uid) return;
      pending.current = {owner:uid, entry:{kind:"notification",id}};
      setTarget(null);
      setFailed(false);
      retry(n => n + 1);
    },
    arrival: target?.application.studentId === uid ? target : null,
    failed: !!uid && failed,
    retry: () => {setFailed(false); retry(n => n + 1);},
    dismiss: () => {pending.current = null; setFailed(false);},
  };
}
