import { useEffect, useState } from "react";
import {
  collection,
  collectionGroup,
  doc,
  getDocFromServer,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  where,
} from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { db, functions } from "../../../lib/firebase";
import { getFirebaseErrorMessage } from "../../../lib/appLogic";
import { timestampMillis } from "../../../lib/eventUtils";
import type { AizuEvent, EventApplication } from "../../../types/domain";
import { applicationStatusLabel } from "../../shared/applicationStatus";
import { EventContactButton } from "../../shared/EventContacts";
import "../../../styles/event-tools.css";

const labels = { deputy: "副代表", reception: "受付", communication: "連絡" };
type Role = keyof typeof labels;
type Member = {
  uid: string;
  role: Role;
  status: "active" | "invited" | "revoked";
  invitationId: string;
  eventId: string;
  eventTitle: string;
  name?: string;
};
type Row = Pick<EventApplication, "id" | "studentName" | "status" | "answers">;
type Audit = {
  actorName: string;
  targetName: string;
  action: string;
  at?: EventApplication["createdAt"];
};
const operations: Record<string, string> = {
  confirmed: "承認",
  attended: "出席記録",
  absent: "欠席記録",
  rejected: "見送り",
  invite: "招待",
  accept: "承諾",
  decline: "辞退",
  change: "変更",
  revoke: "解除",
};
const action = (args: Record<string, unknown>) =>
  httpsCallable(functions, "manageEventStaff")(args);

export function StaffManager({ eventId }: { eventId: string }) {
  const [members, setMembers] = useState<Member[]>([]);
  const [audit, setAudit] = useState<Audit[]>([]);
  const [id, setId] = useState("");
  const [role, setRole] = useState<Role>("deputy");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (!expanded) return;
    const ref = collection(db, "eventStaff", eventId, "operators");
    return onSnapshot(
      ref,
      (s) => setMembers(s.docs.map((d) => d.data() as Member)),
      (e) => setError(getFirebaseErrorMessage(e)),
    );
  }, [eventId, expanded]);
  const send = async (
    type: string,
    targetId: string,
    invitationId?: string,
  ) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action({
        eventId,
        targetId,
        role,
        action: type,
        ...(invitationId ? { invitationId } : {}),
      });
      setNotice("担当者の情報を更新しました。");
      setId("");
    } catch (e) {
      setError(getFirebaseErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <details
      className="event-tool"
      onToggle={(e) => setExpanded(e.currentTarget.open)}
    >
      <summary>共同運営者を管理</summary>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send("invite", id.trim());
        }}
      >
        <label>
          招待する相手のID
          <input required value={id} onChange={(e) => setId(e.target.value)} />
        </label>
        <label>
          付与する役割
          <select
            value={role}
            onChange={(e) => setRole(e.target.value as Role)}
          >
            {Object.entries(labels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" disabled={busy}>
          招待する
        </button>
      </form>
      {members
        .filter((m) => m.status !== "revoked")
        .map((m) => (
          <div key={m.uid} className="event-tool-row">
            <span>
              {m.name || m.uid}　{labels[m.role]}（
              {m.status === "active" ? "承諾済み" : "招待中"}）
            </span>
            <button
              type="button"
              disabled={busy || m.role === role}
              onClick={() => void send("change", m.uid, m.invitationId)}
            >
              選択した役割に変更する
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void send("revoke", m.uid, m.invitationId)}
            >
              解除する
            </button>
          </div>
        ))}
      <button
        type="button"
        onClick={() =>
          void getDocs(
            query(
              collection(db, "eventStaff", eventId, "history"),
              orderBy("at", "desc"),
              limit(50),
            ),
          )
            .then((s) => setAudit(s.docs.map((d) => d.data() as Audit)))
            .catch((e) => setError(getFirebaseErrorMessage(e)))
        }
      >
        最近の操作履歴を表示
      </button>
      {audit.map((entry, i) => (
        <small key={i}>
          {new Date(timestampMillis(entry.at)).toLocaleString("ja-JP")}{" "}
          {entry.actorName}　{operations[entry.action] ?? entry.action}　
          {entry.targetName}
        </small>
      ))}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}

export function StaffAssignments({
  uid,
  onEdit,
  onChat,
}: {
  uid: string;
  onEdit: (event: AizuEvent) => void;
  onChat: (eventId: string) => void;
}) {
  const [members, setMembers] = useState<Member[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<string>();
  useEffect(
    () =>
      onSnapshot(
        query(collectionGroup(db, "operators"), where("uid", "==", uid)),
        (s) => {
          setMembers(
            s.docs
              .map((d) => d.data() as Member)
              .filter((row) => row.status !== "revoked"),
          );
        },
        (e) => setError(getFirebaseErrorMessage(e)),
      ),
    [uid],
  );
  const accept = async (member: Member, operation: string) => {
    setBusy(true);
    setError("");
    try {
      await action({
        eventId: member.eventId,
        targetId: uid,
        invitationId: member.invitationId,
        action: operation,
      });
    } catch (e) {
      setError(getFirebaseErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const edit = async (eventId: string) => {
    try {
      const snapshot = await getDocFromServer(doc(db, "events", eventId));
      if (snapshot.exists())
        onEdit({ ...snapshot.data(), id: eventId } as AizuEvent);
    } catch (e) {
      setError(getFirebaseErrorMessage(e));
    }
  };
  return (
    <details className="event-tool">
      <summary>共同運営の招待と担当イベント</summary>
      <label>
        自分の招待用ID
        <input value={uid} onFocus={(e) => e.currentTarget.select()} readOnly />
      </label>
      {members.map((member) => (
        <div className="event-tool-stack" key={member.eventId}>
          <strong>
            {member.eventTitle}　{labels[member.role]}
          </strong>
          {member.status === "invited" ? (
            <div className="event-tool-row">
              <button
                type="button"
                disabled={busy}
                onClick={() => void accept(member, "accept")}
              >
                招待を受ける
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void accept(member, "decline")}
              >
                辞退する
              </button>
            </div>
          ) : member.role === "communication" ? (
            <div className="event-tool-row">
              <button type="button" onClick={() => onChat(member.eventId)}>
                全体チャット
              </button>
              <EventContactButton
                eventId={member.eventId}
                manager
                label="お知らせ・問い合わせ"
              />
            </div>
          ) : (
            <div className="event-tool-stack">
              {member.role === "deputy" && (
                <button type="button" onClick={() => void edit(member.eventId)}>
                  企画を編集
                </button>
              )}
              <button
                type="button"
                onClick={() =>
                  setSelected((old) =>
                    old === member.eventId ? undefined : member.eventId,
                  )
                }
              >
                担当の参加者一覧
              </button>
              {selected === member.eventId && (
                <StaffRoster key={member.eventId} member={member} />
              )}
            </div>
          )}
        </div>
      ))}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}

function StaffRoster({ member }: { member: Member }) {
  const eventId = member.eventId;
  const [rows, setRows] = useState<Row[]>([]);
  const [more, setMore] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [version, refresh] = useState(0);
  const load = (after?: string) =>
    httpsCallable<object, { rows: Row[]; hasMore: boolean }>(
      functions,
      "getStaffRoster",
    )({
      eventId,
      ...(after ? { after } : {}),
    }).then((r) => r.data);
  useEffect(() => {
    let active = true;
    void httpsCallable<object, { rows: Row[]; hasMore: boolean }>(
      functions,
      "getStaffRoster",
    )({ eventId })
      .then((r) => {
        if (active) {
          setRows(r.data.rows);
          setMore(r.data.hasMore);
        }
      })
      .catch((e) => {
        if (active) {
          setRows([]);
          setError(getFirebaseErrorMessage(e));
        }
      });
    return () => {
      active = false;
    };
  }, [eventId, version]);
  const mutate = async (id: string, status: string) => {
    setBusy(true);
    setError("");
    try {
      await httpsCallable(
        functions,
        "updateEventParticipants",
      )({ eventId, ids: [id], status });
      refresh((v) => v + 1);
    } catch (e) {
      setError(getFirebaseErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="event-tool-stack">
      {rows.map((row) => (
        <article key={row.id} className="event-tool-stack">
          <strong>
            {row.studentName}　{applicationStatusLabel(row.status)}
          </strong>
          {row.answers?.map((answer) => (
            <p key={answer.questionId}>
              {answer.label}　{String(answer.value)}
            </p>
          ))}
          {member.role === "deputy" && row.status === "pending" && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void mutate(row.id, "confirmed")}
            >
              承認
            </button>
          )}
          {member.role === "reception" && row.status === "confirmed" && (
            <div className="event-tool-row">
              <button
                type="button"
                disabled={busy}
                onClick={() => void mutate(row.id, "attended")}
              >
                出席
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void mutate(row.id, "absent")}
              >
                欠席
              </button>
            </div>
          )}
        </article>
      ))}
      {more && (
        <button
          type="button"
          onClick={() =>
            void load(rows.at(-1)?.id)
              .then((r) => {
                setRows((old) => [...old, ...r.rows]);
                setMore(r.hasMore);
              })
              .catch((e) => setError(getFirebaseErrorMessage(e)))
          }
        >
          さらに表示
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
