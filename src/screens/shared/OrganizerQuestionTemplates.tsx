import { useEffect, useState } from "react";
import { httpsCallable } from "firebase/functions";
import { functions } from "../../lib/firebase";
import { getFirebaseErrorMessage } from "../../lib/appLogic";

type Schema = {
  label: string;
  type?: string;
  kind?: string;
  options?: string[];
  required?: boolean;
  containsSensitiveInfo?: boolean;
};
const labels: Record<string,string> = {
  single: "単一選択", multiple: "複数選択", dates: "日程", select: "選択",
  checkbox: "チェック", text: "記述", textarea: "長文",
};
function templateError(reason: unknown) {
  switch ((reason as {code?: string})?.code) {
    case "functions/aborted": return "別画面で更新されました。一覧を再取得し、内容を確認してください。";
    case "functions/not-found": return "削除されたテンプレートです。一覧を再取得してください。";
    case "functions/already-exists": return "同じ名前があります。別のテンプレート名を入力してください。";
    case "functions/resource-exhausted": return "種類ごとに30件までです。不要なテンプレートを削除してください。";
    case "functions/invalid-argument": return "テンプレート名、設問文、選択肢を確認してください。";
    default: return getFirebaseErrorMessage(reason);
  }
}

type Template<Question> = { revision: string; id: string; name: string; questions: Question[] };

export function OrganizerQuestionTemplates<Question extends Schema>({
  kind, questions, apply, validation,
}: {
  kind: "application" | "poll";
  questions: Question[];
  validation?: string;
  apply: (questions: Question[], mode: "append" | "replace") => void;
}) {
  const count = questions.length;
  const [open, setOpen] = useState(false);
  const [templates, setTemplates] = useState<Template<Question>[]>();
  const [selectedId, setSelectedId] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const selected = templates?.find(template => template.id === selectedId);
  useEffect(() => {
    if (!open) return;
    let current = true;
    const request = httpsCallable<Record<string, unknown>, Template<Question>[]>(
      functions, "manageQuestionTemplates",
    );
    void request({ kind, action: "list" }).then(({ data }) => {
      if (!current) return;
      setTemplates(data);
      setNotice("");
      // Re-select explicitly after a refresh to avoid overwriting a renamed version.
      setSelectedId("");
      setLoading(false);
    }).catch((reason) => {
      if (!current) return;
      setTemplates(undefined);
      setLoading(false);
      setError(templateError(reason));
    });
    return () => { current = false; };
  }, [kind, open, reload]);

  const save = async (mode: "new" | "update" | "delete") => {
    if (busy || loading) return;
    if (mode === "update" && !window.confirm(
      `保存済みの「${selected?.name}」を編集中の${count}問で上書きしますか？元のテンプレートは復元できません。`
    )) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const call = httpsCallable<Record<string, unknown>, Template<Question>>(
        functions, "manageQuestionTemplates",
      );
      const { data } = await call(mode === "delete" ? {
        kind, action: "delete", id: selected?.id, revision: selected?.revision,
      } : {
        kind, action: "save", name, questions,
        ...(mode === "update" && { id: selected?.id, revision: selected?.revision }),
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
      setError(templateError(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <details className="event-tool question-templates" onToggle={event => {
      if (event.currentTarget.open) {
        setLoading(true);
        setError("");
        setNotice("");
      }
      setOpen(event.currentTarget.open);
    }}>
      <summary onClick={e => { if (busy) e.preventDefault(); }}>保存した設問テンプレート</summary>
      {open && !loading && templates ? (
        <>
          <label>
            テンプレート
            <select disabled={busy} value={selectedId} onChange={(event) => {
              const id = event.target.value;
              setError("");
              setNotice("");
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
              <ol>
                {selected.questions.map((q, i) => <li key={i}>
                  {q.label}（{labels[q.type ?? q.kind ?? ""] ?? "設問"}
                  {q.required !== undefined && (q.required ? "・必須" : "・任意")}
                  {q.containsSensitiveInfo && "・要配慮"}）
                  {!!q.options?.length && <div>{q.options.join(" ／ ")}</div>}
                </li>)}
              </ol>
              <div className="event-tool-row">
                <button type="button" disabled={busy || count + selected.questions.length > 8}
                  onClick={() => apply(selected.questions, "append")}>現在の設問に追加</button>
                <button type="button" disabled={busy}
                  onClick={() => {
                    if (!count || window.confirm(
                      `編集中の${count}問を「${selected.name}」の${selected.questions.length}問で置き換えますか？編集中の内容は失われます。` +
                      (kind === "application" ? "構成が変わると、保存後に既存回答は過去の設問として扱われます。" : "")
                    )) apply(selected.questions, "replace");
                  }}>現在の設問を置き換え</button>
              </div>
              {count + selected.questions.length > 8 && <p>追加後の設問が8問を超えます。</p>}
            </>
          )}
          <label>
            テンプレート名
            <input value={name} maxLength={60} disabled={busy}
              onKeyDown={event => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) event.preventDefault();
              }}
              onChange={event => setName(event.target.value)}/>
          </label>
          {validation && <p>{validation}</p>}
          <div className="event-tool-row">
            <button type="button" disabled={busy || !name.trim() || !count || !!validation}
              onClick={() => void save("new")}>現在の設問を新規保存</button>
            {selected && (
              <>
                <button type="button" disabled={busy || !name.trim() || !count || !!validation}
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
        <button type="button" disabled={busy || loading} onClick={() => {
          setLoading(true);
          setNotice("");
          setError("");
          setReload(value => value + 1);
        }}>一覧を再取得</button>
      </p>}
      {notice && <p role="status">{notice}</p>}
    </details>
  );
}
