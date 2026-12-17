import { useEffect, useState } from "react";
import { httpsCallable } from "firebase/functions";
import { functions } from "../../lib/firebase";
import { getFirebaseErrorMessage } from "../../lib/appLogic";

type Template<Question> = { id: string; name: string; questions: Question[] };

export function OrganizerQuestionTemplates<Question>({
  kind, questions, apply, count = questions.length,
}: {
  kind: "application" | "poll";
  questions: Question[];
  count?: number;
  apply: (questions: Question[], mode: "append" | "replace") => void;
}) {
  const [open, setOpen] = useState(false);
  const [templates, setTemplates] = useState<Template<Question>[]>();
  const [selectedId, setSelectedId] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [reload, setReload] = useState(0);
  const selected = templates?.find(template => template.id === selectedId);
  useEffect(() => {
    if (!open) return;
    let current = true;
    const request = httpsCallable<Record<string, unknown>, Template<Question>[]>(
      functions, "manageQuestionTemplates",
    );
    void request({ kind, action: "list" }).then(({ data }) => {
      if (current) setTemplates(data);
    }).catch((reason) => {
      if (current) setError(getFirebaseErrorMessage(reason));
    });
    return () => { current = false; };
  }, [kind, open, reload]);

  const save = async (mode: "new" | "update" | "delete") => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const call = httpsCallable<Record<string, unknown>, Template<Question>>(
        functions, "manageQuestionTemplates",
      );
      const { data } = await call(mode === "delete" ? {
        kind, action: "delete", id: selected?.id,
      } : {
        kind, action: "save", name, questions,
        ...(mode === "update" && { id: selected?.id }),
      });
      if (mode === "delete") {
        setTemplates(items => items?.filter(item => item.id !== selected?.id));
        setSelectedId("");
        setName("");
        setNotice("テンプレートを削除しました。");
      } else {
        setTemplates(items => [...(items ?? []).filter(item => item.id !== data.id), data]
          .sort((first, second) => first.name.localeCompare(second.name, "ja")));
        setSelectedId(data.id);
        setNotice("テンプレートを保存しました。");
      }
    } catch (reason) {
      setError(getFirebaseErrorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <details className="event-tool question-templates" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>保存した設問テンプレート</summary>
      {templates ? (
        <>
          <label>
            テンプレート
            <select disabled={busy} value={selectedId} onChange={(event) => {
              const id = event.target.value;
              setSelectedId(id);
              setName(templates.find(item => item.id === id)?.name ?? "");
            }}>
              <option value="">新しいテンプレート</option>
              {templates.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
          {selected && (
            <>
              <p>保存済みの設問は{selected.questions.length}問です。追加は現在の設問を残します。置き換えはこの編集中の設問を入れ替えます。</p>
              <div className="event-tool-row">
                <button type="button" disabled={busy || count + selected.questions.length > 8}
                  onClick={() => apply(selected.questions, "append")}>現在の設問に追加</button>
                <button type="button" disabled={busy}
                  onClick={() => apply(selected.questions, "replace")}>現在の設問を置き換え</button>
              </div>
              {count + selected.questions.length > 8 && <p>追加後の設問が8問を超えます。</p>}
            </>
          )}
          <label>
            テンプレート名
            <input value={name} maxLength={60} disabled={busy} onChange={event => setName(event.target.value)}/>
          </label>
          <div className="event-tool-row">
            <button type="button" disabled={busy || !name.trim() || !count}
              onClick={() => void save("new")}>現在の設問を新規保存</button>
            {selected && (
              <>
                <button type="button" disabled={busy || !name.trim() || !count}
                  onClick={() => void save("update")}>現在の設問で上書き保存</button>
                <button type="button" disabled={busy} onClick={() => {
                  if (window.confirm(`「${selected.name}」を削除しますか？`)) void save("delete");
                }}>テンプレートを削除</button>
              </>
            )}
          </div>
        </>
      ) : !error && <p role="status">テンプレートを読み込み中です。</p>}
      {error && <p role="alert">{error}{" "}
        {!templates && <button type="button" onClick={() => {
          setError("");
          setReload(value => value + 1);
        }}>再試行</button>}
      </p>}
      {notice && <p role="status">{notice}</p>}
    </details>
  );
}
