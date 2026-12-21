import { ReadFeedback, type ReadPhase } from "../../components/ui/ReadFeedback";
import { useEffect, useEffectEvent, useRef, useState, type FormEvent } from "react";
import { httpsCallable } from "firebase/functions";
import { createPortal } from "react-dom";
import { functions } from "../../lib/firebase";
import { getFirebaseErrorMessage } from "../../lib/appLogic";
import { useDialogAccessibility } from "../../hooks/useDialogAccessibility";
import { registrationNumber } from "../organization/organizationDashboardLogic";
import "../../styles/event-tools.css";

type ContactRequest = Record<string, unknown>;
const call = <T,>(request: ContactRequest) =>
  httpsCallable<ContactRequest, T>(
    functions,
    "eventContact",
  )(request).then((r) => r.data);
type Note = {
  createdAt?: number;
  checked?: number;
  nextPerson?: string | null;
  id: string;
  text: string;
  audience: "applicants" | "confirmed";
  important: boolean;
  requiresAck: boolean;
  confirmed?: boolean;
  canConfirm?: boolean;
  count?: number;
  pending?: string[];
  remindedToday?: boolean;
  attachment?: { name: string; type: string };
};
type Notices = {
  nextNotice?: string | null;
  title: string;
  manager: boolean;
  history: Note[];
  audiences?: {
    confirmed: { count: number; token: string };
    applicants: { count: number; token: string };
  };
};
type Thread = { id: string; name: string; resolved: boolean; updatedAt?: number | null };
type InquiryCursor = { seconds: number; nanoseconds: number; id: string };
type InquiryPage = { threads: Thread[]; next: InquiryCursor | null };
type Reply = { id: string; text: string; fromOrganizer: boolean; createdAt: number | null };

export function EventContacts({
  eventId,
  noticeId,
  start = "notices",
  manager = false,
  initialThread,
  messageId,
  onThreadViewed,
  onOpened,
  onClose,
}: {
  eventId: string;
  noticeId?: string;
  start?: "notices" | "inquiries";
  manager?: boolean;
  initialThread?: string;
  messageId?: string;
  onOpened?: () => void;
  onThreadViewed?: (thread: string) => void;
  onClose: () => void;
}) {
  type Receipt = {text:string; count:number; audience:string; fileName:string|null};
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const attachment = useRef<HTMLInputElement>(null);
  const opened = useEffectEvent(() => onOpened?.());
  const [view, setView] = useState(start);
  const threadViewed = useRef(onThreadViewed);
  useEffect(() => { threadViewed.current = onThreadViewed; }, [onThreadViewed]);
  const [result, setResult] = useState<Notices>();
  const [thread, setThread] = useState(initialThread ?? "");
  const [selectedThread, setSelectedThread] = useState<Thread>();
  const [threads, setThreads] = useState<Thread[]>([]);
  const [inquirySearch, setInquirySearch] = useState("");
  const [unresolved, setUnresolved] = useState(false);
  const [cursor, setCursor] = useState<InquiryCursor | null>(null);
  const [nextInquiry, setNextInquiry] = useState<InquiryCursor | null>(null);
  const [threadPhase, setThreadPhase] = useState<ReadPhase>("loading");
  const [messagePhase, setMessagePhase] = useState<ReadPhase>("loading");
  const [noticePhase, setNoticePhase] = useState<ReadPhase>("loading");
  const [failedMessagePage, setFailedMessagePage] = useState<"older" | "newer">();
  const [loadingMessagePage, setLoadingMessagePage] = useState(false);
  const [retryThreads, refreshThreads] = useState(0);
  const [retryMessages, refreshMessages] = useState(0);
  type MessagePage = {revision:string|null;canBlock:boolean;title:string;startAt:number|null;replies:Reply[];next:string|null;nextNewer:string|null;focus:Reply|null;thread:Thread|null};
  const focusNotice = useRef<HTMLElement>(null);
  const [showAll, setShowAll] = useState(false);
  const targetNotice = showAll ? undefined : noticeId;
  const focused = useRef<string | undefined>(undefined);
  const focusReply = useRef<HTMLElement>(null);
  const [context, setContext] = useState<MessagePage>();
  const [older, setOlder] = useState<string | null>(null);
  const [newer, setNewer] = useState<string | null>(null);
  const [showLatest, setShowLatest] = useState(false);
  const [replies, setReplies] = useState<Reply[]>([]);
  const [body, setBody] = useState("");
  const [important, setImportant] = useState(false);
  const [requiresAck, setRequiresAck] = useState(false);
  const [audience, setAudience] = useState<"applicants" | "confirmed">(
    "confirmed",
  );
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [pending, setPending] = useState(false);
  const [version, refresh] = useState(0);
  const [requestId, newRequest] = useState(() => crypto.randomUUID());
  const inquiryAttempt = useRef<{ target: string; text: string; id: string } | undefined>(undefined);
  const action = <T,>(name: string, input: ContactRequest = {}) =>
    call<T>({ eventId, action: name, personal: !manager, ...input });
  useEffect(() => {
    let current = true;
    if (view === "notices") {
      setNoticePhase("loading");
      void call<Notices>({ eventId, action: "list", noticeId: targetNotice, personal: !manager })
        .then((value) => {
          if (!current) return;
          setResult(value);
          setNoticePhase("ready");

        })
        .catch(() => {
          if (current) setNoticePhase("error");
        });
    } else {
      if (!manager || thread) {
        const focus = !showLatest && thread === (initialThread ?? "") ? messageId : undefined;
        setMessagePhase("loading");
        void call<MessagePage>({
          eventId, action: "inquiryPage", targetId: thread, personal: !manager, messageId: focus,
        }).then((page) => {
          if (!current) return;
          setContext(page);
          setMessagePhase("ready");
          setFailedMessagePage(undefined);
          if (start === "inquiries" && (page.thread || page.replies.length || page.focus) &&
            (!messageId || page.focus?.id === messageId)) opened();
          if (page.thread) setSelectedThread(page.thread);
          setReplies(page.replies);
          setOlder(page.next);
          setNewer(page.nextNewer);
          if (focus && !page.focus) setError("通知のメッセージは見つかりませんでした。");
        })
          .catch(() => {
            if (current) setMessagePhase("error");
          });
      }
    }
    return () => {
      current = false;
    };
  }, [eventId, initialThread, manager, messageId, targetNotice, retryMessages, showLatest, start, thread, version, view]);
  useEffect(() => {
    if (view === "inquiries" && thread && context &&
      (!messageId || context.focus?.id === messageId)) threadViewed.current?.(thread);
  }, [view, context, thread, messageId]);
  useEffect(() => {
    if (view !== "inquiries" || !manager) return;
    let active = true;
    setThreadPhase("loading");
    void call<InquiryPage>({
      action: "inquiries", eventId, search: inquirySearch, unresolved, after: cursor,
    }).then((page) => {
      if (!active) return;
      setThreads((previous) => cursor ?
        [...new Map([...previous, ...page.threads].map((row) => [row.id, row])).values()] :
        page.threads,
      );
      setSelectedThread((previous) =>
        previous ? page.threads.find((row) => row.id === previous.id) ?? previous : undefined,
      );
      setNextInquiry(page.next);
      setThreadPhase("ready");
    }).catch(() => {
      if (active) setThreadPhase("error");
    });
    return () => { active = false; };
  }, [cursor, eventId, inquirySearch, manager, retryThreads, unresolved, version, view]);
  useEffect(() => {
    if (!context?.focus) return;
    focusReply.current?.scrollIntoView({block: "center"});
    focusReply.current?.focus({preventScroll: true});
  }, [context?.focus]);

  useEffect(() => {
    const article = focusNotice.current;
    if (!article || !targetNotice || noticePhase !== "ready" ||
        view !== "notices" || focused.current === targetNotice) return;
    article.scrollIntoView({block:"center"});
    article.focus({preventScroll:true});
    focused.current = targetNotice;
    opened();
  }, [noticePhase, targetNotice, view, result]);

  const canDiscardDraft = () => (!body.trim() && !file) ||
    window.confirm("入力中の本文・添付を破棄しますか？");
  const close = () => {
    if (!pending && canDiscardDraft()) onClose();
  };
  const ref = useDialogAccessibility<HTMLDivElement>(close);
  const threadLabel = (row: Thread) =>
    `${row.name}（識別番号 ${registrationNumber(eventId, row.id)}${row.resolved ? "・対応済み" : ""}）${row.updatedAt ? " " + new Date(row.updatedAt).toLocaleString("ja-JP", {timeZone: "Asia/Tokyo"}) : ""}`;

  const run = async (fn: () => Promise<void>, update = true) => {
    setPending(true);
    setError("");
    setFeedback("");
    try {
      await fn();
      if (update) {
        setCursor(null);
        refresh((n) => n + 1);
      }
    } catch (e) {
      setError((e as {code?:string}).code === "functions/aborted"
        ? "問い合わせが更新されました。再読み込みして新着を確認してください。"
        : getFirebaseErrorMessage(e));
    } finally {
      setPending(false);
    }
  };
  const loadMessagePage = async (direction: "older" | "newer") => {
    const boundary = direction === "older" ? older : newer;
    if (!boundary || loadingMessagePage) return;
    setLoadingMessagePage(true);
    setFailedMessagePage(undefined);
    try {
      const page = await action<MessagePage>("inquiryPage", {
        targetId: thread, [direction === "older" ? "before" : "after"]: boundary,
      });
      setReplies(previous => {
        const combined = direction === "older" ? [...page.replies, ...previous] : [...previous, ...page.replies];
        return [...new Map(combined.map(reply => [reply.id, reply])).values()];
      });
      if (direction === "older") setOlder(page.next);
      else setNewer(page.nextNewer);
    } catch {
      setFailedMessagePage(direction);
    } finally {
      setLoadingMessagePage(false);
    }
  };

  const send = (e: FormEvent) => {
    e.preventDefault();
    if (pending || (view === "notices" && receipt)) return;
    void run(async () => {
      const selected = result?.audiences?.[audience];
      let feedback = "送信しました。";
      if (view === "notices") {
        const payload = file
          ? {
              name: file.name,
              contentType: file.type,
              size: file.size,
              contentBase64: btoa(
                Array.from(new Uint8Array(await file.arrayBuffer()), (byte) =>
                  String.fromCharCode(byte),
                ).join(""),
              ),
            }
          : null;
        try {
          const sent = await action<{count:number}>("publish", {
            text: body,
            important,
            requiresAck,
            audience,
            token: selected?.token,
            requestId,
            file: payload,
          });
          const group = audience === "confirmed" ? "参加確定・出席済み" : "有効な申込者全員";
          feedback += ` ${group} ${sent.count}人「${body}」${file ? " 添付 " + file.name : ""}`;
        } catch (error) {
          const saved = await action<Receipt | null>("publishStatus", {requestId})
            .catch(() => null);
          if (!saved) throw error;
          setReceipt(saved);
          return;
        }
        setImportant(false);
        setRequiresAck(false);
        setAudience("confirmed");
        if (attachment.current) attachment.current.value = "";
      } else {
        const text = body.trim();
        if (inquiryAttempt.current?.target !== thread ||
          inquiryAttempt.current?.text !== text) {
          inquiryAttempt.current = { target: thread, text, id: crypto.randomUUID() };
        }
        await action("inquirySend", {
          text, targetId: thread, requestId: inquiryAttempt.current.id,
        });
        inquiryAttempt.current = undefined;
        setShowLatest(true);
      }
      setBody("");
      setFile(null);
      if (view === "notices") newRequest(crypto.randomUUID());
      setFeedback(feedback);
    });
  };
  return createPortal(
    <div className="report-backdrop" onClick={close}>
      <div
        className="report-dialog event-tool"
        ref={ref}
        role="dialog"
        aria-label="イベントの連絡"
        aria-modal="true"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="event-tool-row">
          <h2>{(view === "inquiries" ? context?.title : result?.title) ?? "イベントの連絡"}</h2>
          <button type="button" disabled={pending} onClick={close}>
            閉じる
          </button>
        </div>
        <div className="event-tool-row">
          <button
            type="button"
            disabled={pending || loadingMessagePage}
            aria-pressed={view === "notices"}
            onClick={() => {
              if (view === "notices" || !canDiscardDraft()) return;
              setBody("");
              setFile(null);
              setError("");
              setFeedback("");
              setView("notices");
            }}
          >
            対象別のお知らせ
          </button>
          <button
            type="button"
            disabled={pending || loadingMessagePage}
            aria-pressed={view === "inquiries"}
            onClick={() => {
              if (view === "inquiries" || !canDiscardDraft()) return;
              setBody("");
              setFile(null);
              setError("");
              setFeedback("");
              setView("inquiries");
            }}
          >
            個別の問い合わせ
          </button>
          <button type="button" disabled={pending || loadingMessagePage} onClick={() => {
            setCursor(null);
            refresh((n) => n + 1);
          }}>
            再読み込み
          </button>
        </div>
        {error && <p role="alert">{error}</p>}
        {feedback && <p role="status">{feedback}</p>}
        {view === "notices" && (
          <>
            {result?.manager && (
              <form onSubmit={send}>
                {receipt && <div role="status">
                  <p>送信済み（{receipt.audience === "confirmed" ? "参加確定・出席済み" : "有効な申込者全員"} {receipt.count}人）</p>
                  <p>{receipt.text}</p>
                  {receipt.fileName && <p>添付 {receipt.fileName}</p>}
                  <button type="button" disabled={pending} onClick={() => {
                    setReceipt(null);
                    newRequest(crypto.randomUUID());
                    setImportant(false);
                    setRequiresAck(false);
                    setAudience("confirmed");
                  }}>送信済みの内容を確認し、入力を残して別の案内を作成</button>
                </div>}
                <fieldset disabled={pending || !!receipt} style={{border:0, padding:0, margin:0, minWidth:0}}>
                  <label>
                    送信先
                    <select
                      value={audience}
                      onChange={(e) =>
                        setAudience(e.target.value as typeof audience)
                      }
                    >
                      <option value="confirmed">参加確定・出席済み</option>
                      <option value="applicants">有効な申込者全員</option>
                    </select>
                  </label>
                  <p>対象 {result.audiences?.[audience].count ?? 0} 人</p>
                  <label>
                    案内
                    <textarea
                      value={body}
                      onChange={(e) => setBody(e.target.value)}
                      maxLength={2000}
                      required
                    />
                  </label>
                  <label>
                    添付（900KB以内）
                    <input
                      type="file"
                      ref={attachment}
                      accept=".jpg,.jpeg,.png,.webp,.pdf,.txt,.csv"
                      onChange={(e) => {
                        const next = e.target.files?.[0];
                        if (next && next.size > 900 * 1024) {
                          setError("添付は900KB以内です。");
                          e.target.value = "";
                          setFile(null);
                        } else setFile(next ?? null);
                      }}
                    />
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={important}
                      onChange={(e) => {
                        setImportant(e.target.checked);
                        if (!e.target.checked) setRequiresAck(false);
                      }}
                    />
                    重要連絡
                  </label>
                  {important && (
                    <label>
                      <input
                        type="checkbox"
                        checked={requiresAck}
                        onChange={(e) => setRequiresAck(e.target.checked)}
                      />
                      確認を求める
                    </label>
                  )}
                  <button
                    type="submit"
                    disabled={pending || !result.audiences?.[audience].count}
                  >
                    この対象に送信
                  </button>
                </fieldset>
              </form>
            )}
            <ReadFeedback phase={noticePhase} loading="お知らせを読み込み中です。"
              error="お知らせを取得できませんでした。"
              empty={result?.history.length === 0 && !result.nextNotice ? "お知らせはありません。" : undefined}
              onRetry={() => refreshMessages(n => n + 1)} />
            {result?.history.map((note) => (
              <article className="event-tool-stack" key={note.id}
                ref={note.id === targetNotice ? focusNotice : undefined}
                tabIndex={-1}>
                {note.createdAt && <time>{new Date(note.createdAt).toLocaleString("ja-JP",{timeZone:"Asia/Tokyo"})}（日本時間）</time>}
                <strong>
                  {note.important ? "重要連絡" : "お知らせ"}
                  {note.id === targetNotice ? "（通知から表示）" : ""}
                </strong>
                <small>
                  {note.audience === "confirmed"
                    ? "参加確定・出席済み向け"
                    : "申込者向け"}
                </small>
                <p className="event-multiline">{note.text}</p>
                {note.attachment && (
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() =>
                      void run(async () => {
                        const response = await action<{ content: string }>(
                          "attachment",
                          { noticeId: note.id },
                        );
                        const url = URL.createObjectURL(
                          new Blob(
                            [
                              Uint8Array.from(atob(response.content), (c) =>
                                c.charCodeAt(0),
                              ),
                            ],
                            { type: "application/octet-stream" },
                          ),
                        );
                        const link = document.createElement("a");
                        link.href = url;
                        link.download = note.attachment!.name;
                        link.click();
                        setTimeout(() => URL.revokeObjectURL(url), 1000);
                      }, false)
                    }
                  >
                    {note.attachment.name}を保存
                  </button>
                )}
                {note.requiresAck &&
                  (result.manager && (
                    <>
                      <p>
                        {note.nextPerson && "取得分の"}確認済み{" "}
                        {(note.checked ?? note.count ?? 0) - (note.pending?.length ?? 0)} /{" "}
                        {note.checked ?? note.count ?? 0} 人
                      </p>
                      {note.nextPerson && <button type="button" disabled={pending || noticePhase==="loading"}
                        onClick={() => void run(async () => {
                          const data = await action<Notices>("list",{noticeId:note.id,afterPerson:note.nextPerson});
                          const more = data.history[0];
                          if (!more) throw new Error("お知らせを再取得してください。");
                          setResult(current => current && current === result ? {...current,
                            history:current.history.map(row => row.id !== note.id ? row : {...row,
                              nextPerson:more.nextPerson, checked:(row.checked ?? 0)+(more.checked ?? 0),
                              pending:[...row.pending ?? [], ...more.pending ?? []]})} : current);
                        },false)}>確認状況をさらに取得（対象 {note.count}人）</button>}
                      {!!note.pending?.length && (
                        <details>
                          <summary>未確認の参加者</summary>
                          <p>{note.pending.join("、")}</p>
                        </details>
                      )}
                      <button
                        type="button"
                        disabled={
                          pending || !!note.nextPerson || note.remindedToday || !note.pending?.length
                        }
                        onClick={() =>
                          void run(async () => {
                            const data = await action<{ count: number }>(
                              "remind",
                              { noticeId: note.id },
                            );
                            setFeedback(
                              data.count + "人への再通知を受け付けました。",
                            );
                          })
                        }
                      >
                        未確認者に再通知
                      </button>
                    </>
                  ))}
                {note.requiresAck && note.canConfirm && (
                    <button
                      type="button"
                      disabled={pending || note.confirmed}
                      onClick={() =>
                        void run(async () => {
                          await action("confirm", { noticeId: note.id });
                        })
                      }
                    >
                      {note.confirmed ? "確認済み" : "確認しました"}
                    </button>
                  )}
              </article>
            ))}
            {targetNotice && <button type="button" onClick={() => setShowAll(true)}>お知らせ一覧へ</button>}
            {result?.nextNotice && <button type="button" disabled={pending || noticePhase==="loading"}
              onClick={() => void run(async () => {
                const data = await action<Notices>("list",{afterNotice:result.nextNotice});
                setResult(current => current && current === result ? {...current,
                  nextNotice:data.nextNotice, history:[...current.history,...data.history]} : current);
              },false)}>過去のお知らせをさらに読む</button>}
          </>
        )}
        {view === "inquiries" && (
          <>
            {manager && (
              <>
                <label>
                  相談者名で検索
                  <input type="search" maxLength={120} value={inquirySearch}
                    onChange={(e) => {
                      setInquirySearch(e.target.value);
                      setThreads([]);
                      setNextInquiry(null);
                      setThreadPhase("loading");
                      setCursor(null);
                    }} />
                </label>
                <label>
                  <input type="checkbox" checked={unresolved}
                    onChange={(e) => {
                      setUnresolved(e.target.checked);
                      setThreads([]);
                      setNextInquiry(null);
                      setThreadPhase("loading");
                      setCursor(null);
                    }} />
                  未対応のみ
                </label>
                <label>
                  問い合わせ
                  <select
                    value={thread}
                    disabled={pending || loadingMessagePage}
                    onChange={(e) => {
                      if (!canDiscardDraft()) return;
                      setContext(undefined);
                      setMessagePhase("loading");
                      setFailedMessagePage(undefined);
                      setOlder(null);
                      setNewer(null);
                      setShowLatest(false);
                      setReplies([]);
                      setBody("");
                      setError("");
                      setFeedback("");
                      setThread(e.target.value);
                      setSelectedThread(threads.find((row) => row.id === e.target.value));
                    }}
                  >
                    <option value="">問い合わせを選ぶ</option>
                    {thread && !threads.some((row) => row.id === thread) && (
                      <option value={thread}>{selectedThread?.id === thread ? threadLabel(selectedThread) : "通知の問い合わせ"}（表示中）</option>
                    )}
                    {threads.map((row) => (
                      <option value={row.id} key={row.id}>
                        {threadLabel(row)}
                      </option>
                    ))}
                  </select>
                </label>
                <ReadFeedback phase={threadPhase} loading="問い合わせ一覧を読み込み中です。"
                  error="問い合わせ一覧を取得できませんでした。"
                  empty={!threads.length ? (nextInquiry ? "表示済みの範囲に該当する問い合わせはありません。" :
                    "該当する問い合わせはありません。") : undefined}
                  onRetry={() => refreshThreads(n => n + 1)} />
                {nextInquiry && threadPhase !== "error" && (
                  <button type="button" disabled={pending || threadPhase === "loading"}
                    onClick={() => setCursor(nextInquiry)}>
                    古い問い合わせをさらに読み込む
                  </button>
                )}
              </>
            )}
            {(!manager || thread) && (
              <>
                <p>
                  {manager
                    ? "相談者と対応担当者だけが閲覧できます。"
                    : "主催者だけに届きます。送信しても参加申請は行われません。"}
                </p>
                {context?.startAt && <p>開催日 {new Date(context.startAt).toLocaleString("ja-JP", {timeZone:"Asia/Tokyo"})}</p>}
                <ReadFeedback phase={messagePhase} loading="メッセージを読み込み中です。"
                  error="メッセージを取得できませんでした。"
                  empty={!replies.length ? "まだメッセージはありません。" : undefined}
                  onRetry={() => refreshMessages(n => n + 1)} />
                {older && <button type="button" disabled={pending || loadingMessagePage || messagePhase !== "ready"}
                  onClick={() => void loadMessagePage("older")}>古いメッセージを読み込む</button>}
                {replies.map((reply) => (
                  <article key={reply.id} tabIndex={context?.focus?.id === reply.id ? -1 : undefined}
                    ref={context?.focus?.id === reply.id ? focusReply : undefined}>
                    {context?.focus?.id === reply.id && <small>通知のメッセージ</small>}
                    <strong>{reply.fromOrganizer ? "主催者" :
                      manager && selectedThread?.id === thread ? threadLabel(selectedThread) : "相談者"}</strong>
                    {reply.createdAt != null && <time dateTime={new Date(reply.createdAt).toISOString()}>
                      {new Date(reply.createdAt).toLocaleString("ja-JP", {timeZone: "Asia/Tokyo"})}
                    </time>}
                    <p className="event-multiline">{reply.text}</p>
                    {reply.fromOrganizer!==manager&&<button type="button" disabled={pending} onClick={()=>{
                      const reason=window.prompt("通報する理由を入力してください。");
                      if(reason?.trim())void run(async()=>{
                        await action("reportInquiry",{targetId:thread,messageId:reply.id,reason});
                        setFeedback("通報を受け付けました。");
                      },false);
                    }}>この連絡を通報</button>}
                  </article>
                ))}
                {newer && <button type="button" disabled={pending || loadingMessagePage || messagePhase !== "ready"}
                  onClick={() => void loadMessagePage("newer")}>新しいメッセージを読み込む</button>}
                <ReadFeedback phase={failedMessagePage ? "error" : loadingMessagePage ? "loading" : "ready"}
                  loading="追加のメッセージを読み込み中です。"
                  error="追加のメッセージを取得できませんでした。"
                  onRetry={() => { if (failedMessagePage) void loadMessagePage(failedMessagePage); }} />
                {!!replies.length && manager && context?.canBlock === false &&
                  <p>ブロックは主催者本人だけが行えます。必要に応じて通報するか、主催者に相談してください。</p>}
                {!!replies.length && context?.canBlock && <button type="button" disabled={pending} onClick={()=>{
                  if(window.confirm(manager && selectedThread?.id === thread ? `${threadLabel(selectedThread)}からの連絡をブロックしますか？` : "相手からの個別連絡をブロックしますか？"))void run(async()=>{
                    await action("blockInquiry",{targetId:thread});
                    setFeedback("個別連絡をブロックしました。");
                  },false);
                }}>個別連絡をブロック</button>}
                <form onSubmit={send}>
                  <label>
                    問い合わせ内容
                    <textarea
                      required
                      disabled={pending}
                      maxLength={2000}
                      value={body}
                      onChange={(e) => setBody(e.target.value)}
                    />
                  </label>
                  <button type="submit" disabled={pending || loadingMessagePage || !context}>
                    送信
                  </button>
                </form>
                {manager && (
                  <button
                    type="button"
                    disabled={pending || !context?.thread || !!newer}
                    onClick={() =>
                      void run(async () => {
                        const resolved = !selectedThread?.resolved;
                        await action("resolve", {
                          revision: context?.revision,
                          targetId: thread,
                          resolved,
                        });
                        setSelectedThread((row) => row ? { ...row, resolved } : row);
                      })
                    }
                  >
                    {selectedThread?.resolved
                      ? "未対応に戻す"
                      : "対応済みにする"}
                  </button>
                )}
              </>
            )}
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}

export function EventContactButton({
  eventId,
  manager,
  start,
  label,
}: {
  eventId: string;
  manager?: boolean;
  start?: "notices" | "inquiries";
  label: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        {label}
      </button>
      {open && (
        <EventContacts
          eventId={eventId}
          manager={manager}
          start={start}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
