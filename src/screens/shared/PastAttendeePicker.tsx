import { sourceLabel } from "../../lib/sourceLabel";
import { useState } from "react";
import { registrationNumber } from "../organization/organizationDashboardLogic";
import { httpsCallable } from "firebase/functions";
import { getFirebaseErrorMessage } from "../../lib/appLogic";
import { functions } from "../../lib/firebase";
import type { AizuEvent } from "../../types/domain";

type Source = Pick<AizuEvent, "id" | "title" | "startAt" | "endAt">;
type Candidate = { id: string; name: string };
type Page = {
  sourceId: string;
  candidates: Candidate[];
  excluded: number;
  next: string | null;
};
const loadPage = httpsCallable<
  { action: string; eventId: string; sourceId: string; after?: string }, Page
>(functions, "eventQuestionnaires");

export function PastAttendeePicker({
  eventId, events, targets, disabled, onAdd,
}: {
  eventId: string;
  events: Source[];
  targets: string;
  disabled: boolean;
  onAdd: (value: string) => void;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [sourceId, setSourceId] = useState("");
  const pastEvents = events.filter(event => {
    const end = (event.endAt ?? event.startAt)?.toMillis();
    return event.id !== eventId && end !== undefined && end <= Date.now();
  });
  const source = pastEvents.find(event => event.id === sourceId);
  return (
    <details className="event-tool past-attendees">
      <summary>過去の出席者から追加</summary>
      <p>出席済みで、現在も募集案内を許可している学生だけが選べます。</p>
      {pastEvents.length ? (
        <label>
          出席者の参照元
          <select value={source?.id ?? ""} disabled={disabled}
            onChange={event => {
              if (selected.length && !window.confirm("未追加の選択を破棄して参照元を変更しますか？")) return;
              setSelected([]);
              setSourceId(event.target.value);
            }}>
            <option value="">開催済みのイベントを選ぶ</option>
            {pastEvents.map(event => <option key={event.id} value={event.id}>{sourceLabel(event, events)}</option>)}
          </select>
        </label>
      ) : <p>参照できる開催済みイベントがありません。</p>}
      {source && <p>参照元「{sourceLabel(source, events)}」</p>}
      {source && <AttendeePage key={source.id} eventId={eventId} source={source} selected={selected} setSelected={setSelected}
        targets={targets} disabled={disabled} onAdd={onAdd}/>}
    </details>
  );
}

function AttendeePage({
  eventId, source, targets, disabled, onAdd, selected, setSelected,
}: {
  eventId: string;
  source: Source;
  selected: string[];
  setSelected: React.Dispatch<React.SetStateAction<string[]>>;
  targets: string;
  disabled: boolean;
  onAdd: (value: string) => void;
}) {
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [next, setNext] = useState<string | null>();
  const [excluded, setExcluded] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const existing = new Set(targets.split(/\s+/).filter(Boolean));
  const additions = selected.filter(id => !existing.has(id));
  const duplicates = candidates.filter(candidate => existing.has(candidate.id));
  const remaining = Math.max(0, 100 - existing.size);
  const canAdd = additions.length > 0 && additions.length <= remaining;

  const load = async () => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const { data } = await loadPage({
        action: "recruitmentPastAttendees", eventId, sourceId: source.id,
        ...(next && { after: next }),
      });
      if (data.sourceId !== source.id) throw new Error("参照元を再選択してください。");
      setCandidates(prior => [...new Map([...prior, ...data.candidates]
        .map(candidate => [candidate.id, candidate])).values()]);
      setExcluded(prior => prior + data.excluded);
      setNext(data.next);
    } catch (reason) {
      setError(getFirebaseErrorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="event-tool-stack" aria-label={`「${source.title}」の出席者候補`}>
      {next !== null && <button type="button" disabled={disabled || busy} onClick={() => void load()}>
        {next ? "次の候補を読み込む" : "出席者候補を読み込む"}
      </button>}
      {next !== undefined && (
        <>
          <p>取得分の候補 {candidates.length}人・除外 {excluded}件・名簿と重複 {duplicates.length}人</p>
          {candidates.length > 0 && (
            <fieldset>
              <legend>追加する出席者</legend>
              {candidates.map(candidate => (
                <label key={candidate.id}>
                  <input type="checkbox" checked={selected.includes(candidate.id) && !existing.has(candidate.id)}
                    disabled={disabled || busy || existing.has(candidate.id)}
                    onChange={event => {
                      const checked = event.target.checked;
                      setSelected(prior => checked ? [...prior, candidate.id] : prior.filter(id => id !== candidate.id));
                    }}/>
                  {candidate.name} · {registrationNumber(source.id, candidate.id)}
                  {existing.has(candidate.id) ? "（入力済み）" : ""}
                </label>
              ))}
            </fieldset>
          )}
          <p>追加予定 {additions.length}人・残り {remaining}人（上限100人）</p>
          {additions.length > remaining && <p>上限以内になるよう選択を減らしてください。</p>}
          <button type="button" disabled={disabled || busy || !canAdd} onClick={() => {
            onAdd([...existing, ...additions].join("\n"));
            setSelected([]);
            setNotice(`${additions.length}人を入力欄に追加しました。対象を確認して保存してください。`);
          }}>選んだ人を募集対象に追加</button>
        </>
      )}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
