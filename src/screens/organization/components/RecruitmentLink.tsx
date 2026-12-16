import { useState, useEffect } from "react";
import { createPortal } from "react-dom";
import { QrCode, Share2, Copy, X } from "lucide-react";
import { useDialogAccessibility } from "../../../hooks/useDialogAccessibility";
import { recruitmentUrl } from "../../../lib/entryLinks";
import type { AizuEvent } from "../../../types/domain";
import "../../../styles/event-tools.css";

export function RecruitmentLink({ event }: { event: AizuEvent }) {
  const [open, setOpen] = useState(false);
  if (event.status !== "published") return null;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        <QrCode size={15} />
        募集用リンク
      </button>
      {open && <LinkDialog event={event} close={() => setOpen(false)} />}
    </>
  );
}

function LinkDialog({ event, close }: { event: AizuEvent; close: () => void }) {
  const ref = useDialogAccessibility<HTMLDivElement>(close);
  const url = recruitmentUrl(event.id, window.location.origin);
  const [qr, setQr] = useState("");
  const [notice, setNotice] = useState("");
  useEffect(() => {
    let active = true;
    void import("qrcode")
      .then(({ default: QR }) => QR.toDataURL(url, { width: 360, margin: 4 }))
      .then((value) => {
        if (active) setQr(value);
      })
      .catch(() => {
        if (active) setNotice("QRを作成できません。リンクをご利用ください。");
      });
    return () => {
      active = false;
    };
  }, [url]);
  const share = async (native: boolean) => {
    try {
      if (native)
        await navigator.share({ title: event.title, text: event.title, url });
      else {
        await navigator.clipboard.writeText(url);
        setNotice("募集リンクをコピーしました。");
      }
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError"))
        setNotice("下のリンクを選択してコピーしてください。");
    }
  };
  return createPortal(
    <div className="report-backdrop" onClick={close}>
      <div
        ref={ref}
        className="report-dialog event-tool"
        role="dialog"
        aria-modal="true"
        aria-label="募集用リンクとQRコード"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="event-tool-row">
          <h2>募集用リンクとQRコード</h2>
          <button
            className="icon-button"
            type="button"
            onClick={close}
            aria-label="閉じる"
          >
            <X size={17} />
          </button>
        </div>
        <strong>{event.title}</strong>
        <p>参加者の募集用です。当日の受付コードは含みません。</p>
        {qr && (
          <img
            src={qr}
            alt="申込ページを開く募集用QRコード"
            className="join-qr"
          />
        )}
        <div className="event-tool-row">
          <button type="button" onClick={() => void share(false)}>
            <Copy size={15} />
            リンクをコピー
          </button>
          {typeof navigator.share === "function" && (
            <button type="button" onClick={() => void share(true)}>
              <Share2 size={15} />
              端末で共有
            </button>
          )}
        </div>
        <input
          aria-label="募集URL"
          value={url}
          readOnly
          onFocus={(e) => e.target.select()}
        />
        <div role="status">{notice}</div>
      </div>
    </div>,
    document.body,
  );
}
