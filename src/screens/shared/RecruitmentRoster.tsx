import { useDeadline } from "../../hooks/useDeadline";
import { sourceLabel } from "../../lib/sourceLabel";
import { useQuestionnaireOperation } from "../../hooks/useQuestionnaireOperation";
import { useEffect, useRef, useState } from "react";
import { PastAttendeePicker } from "./PastAttendeePicker";
import { getFirebaseErrorMessage } from "../../lib/appLogic";
import {
  requestQuestionnaire,
  type QuestionnaireInput,
} from "../../repositories/questionnaireRepository";
import type { AizuEvent } from "../../types/domain";

type Draft<T> = { value: T; revision: string | null };
type Recruitment = {
  revision: string | null;
  targets: string[];
  applied: number;
  notComing: number;
  missing: number;
  preview: string[];
  open: boolean; closesAt?: number; tomorrow?: number; available?: number;
};
export function RecruitmentRoster({
  eventId,
  previous,
}: {
  eventId: string;
  previous: Pick<AizuEvent, "id" | "title" | "startAt" | "endAt">[];
}) {
  const [settings, setSettings] = useState<Recruitment>();
  const [rosterVerified, setRosterVerified] = useState(false);
  const rosterRequest = useRef(0);
  const [rosterDraft, setRosterDraft] = useState<Draft<string>>();
  const targetDraft = rosterDraft?.value;
  const setTargetDraft = (value?: string) =>
    setRosterDraft((current) =>
      value === undefined
        ? undefined
        : {
            value,
            revision: current ? current.revision : (settings?.revision ?? null),
          },
    );
  const rosterConflict =
    rosterDraft && rosterDraft.revision !== (settings?.revision ?? null);
  const targets = targetDraft ?? settings?.targets.join("\n") ?? "";
  const [followersDone, setFollowersDone] = useState(false);
  const ids = targets.split(/\s+/).filter(Boolean);
  const unique = [...new Set(ids)];
  const rosterFull = unique.length >= 100;
  const closed = useDeadline(settings?.closesAt);
  const tomorrow = useDeadline(settings?.tomorrow);
  const accepting = !!settings?.open && !closed;
  const available = settings?.available ?? settings?.missing ?? 0;
  const [followersCursor, setFollowersCursor] = useState<string | null>(null);
  const [unimportedFollowers, setUnimportedFollowers] = useState<string[]>([]);
  const [previousId, setPreviousId] = useState("");
  const previousSelection = useRef(0);
  const [previousRoster, setPreviousRoster] = useState<{
    sourceId: string;
    targets: string[];
  } | null>(null);
  const previousSource = previous.find((event) => event.id === previousId);
  const previousTargets =
    previousSource && previousRoster?.sourceId === previousSource.id
      ? previousRoster.targets
      : undefined;
  const [rosterVersion, reloadRoster] = useState(0);
  useEffect(() => {
    if (tomorrow && accepting) reloadRoster(n => n + 1);
  }, [tomorrow, accepting]);
  const { busy, error, notice, setError, run } = useQuestionnaireOperation(
    "",
    () => reloadRoster((n) => n + 1),
  );

  useEffect(() => {
    let active = true;
    const version = ++rosterRequest.current;
    void requestQuestionnaire<Recruitment>("recruitmentList", { eventId })
      .then((settings) => {
        if (!active || rosterRequest.current !== version) return;
        setSettings(settings);
        setRosterVerified(true);
      })
      .catch((error) => {
        if (active && rosterRequest.current === version)
          setError(getFirebaseErrorMessage(error));
      });
    return () => {
      active = false;
    };
  }, [eventId, rosterVersion, setError]);

  const scoped = <T,>(action: string, data: QuestionnaireInput = {}) =>
    requestQuestionnaire<T>(action, { eventId, ...data });

  return (
    <details>
      <summary>募集対象と未回答者への案内</summary>
      {settings && !accepting && <p role="status">募集受付は終了しました。</p>}
      {busy && <p role="status">募集対象を処理しています。</p>}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <button
        type="button"
        disabled={busy || !accepting || rosterFull || followersDone}
        onClick={() =>
          void run(async () => {
            const result = unimportedFollowers.length
              ? { targets: unimportedFollowers, next: followersCursor }
              : await scoped<{ targets: string[]; next: string | null }>(
                  "recruitmentFollowers",
                  { after: followersCursor },
                );
            const existing = [...new Set(targets.split(/\s+/).filter(Boolean))];
            const available = result.targets.filter(
              (id) => !existing.includes(id),
            );
            const capacity = Math.max(0, 100 - existing.length);
            const imported = available.slice(0, capacity);
            setTargetDraft([...existing, ...imported].join("\n"));
            setUnimportedFollowers(available.slice(capacity));
            setFollowersCursor(result.next);
            setFollowersDone(!result.next && available.length <= capacity);
            return `${imported.length}人のIDを取り込みました。${
              available.length > capacity || result.next
                ? "未取込の希望者がいます。対象を分けて確認してください。"
                : "対象を確認して保存してください。"
            }`;
          })
        }
      >
        次回案内を希望した人を取り込む
      </button>
      <p>対象 {unique.length}人（重複 {ids.length - unique.length}行を除外）</p>
      {unique.length > 100 && <p role="alert">上限を{unique.length - 100}人超えています。</p>}
      {unique.length === 100 && (
        <p>上限の100人です。対象を減らすと続きから取り込めます。</p>
      )}
      {!!unimportedFollowers.length && (
        <p>このページの未取込 {unimportedFollowers.length}人</p>
      )}
      {followersCursor && <p>次のページにも候補がいます。</p>}
      {followersDone && (
        <p>
          最後のページまで確認しました。
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setFollowersDone(false);
              setFollowersCursor(null);
            }}
          >
            先頭から再確認する
          </button>
        </p>
      )}
      <PastAttendeePicker
        eventId={eventId}
        events={previous}
        targets={targets}
        disabled={busy || !accepting}
        onAdd={setTargetDraft}
      />
      <label>
        募集案内用ID（1行に1人、100人まで）
        <textarea
          value={targets}
          disabled={busy || closed || settings?.open === false}
          onChange={(e) => setTargetDraft(e.target.value)}
        />
      </label>
      <div className="event-tool-row">
        <label>
          参照する前回のイベント
          <select
            value={previousId}
            onChange={(e) => {
              previousSelection.current++;
              setPreviousId(e.target.value);
              setPreviousRoster(null);
            }}
          >
            <option value="">選択してください</option>
            {previous
              .filter((e) => e.id !== eventId)
              .map((e) => (
                <option key={e.id} value={e.id}>
                  {sourceLabel(e, previous)}
                </option>
              ))}
          </select>
        </label>
        <button
          type="button"
          disabled={busy || !previousId || !accepting}
          onClick={() =>
            void run(async () => {
              const sourceId = previousId;
              const selection = previousSelection.current;
              const r = await scoped<{ targets: string[] }>("recruitmentSave", {
                previousEventId: sourceId,
              }).catch((error) => {
                if (previousSelection.current === selection) throw error;
              });
              if (!r || previousSelection.current !== selection) return "";
              setPreviousRoster({ sourceId, targets: r.targets });
              return "前回の対象を取得しました。追加または置き換えを選択してください。";
            })
          }
        >
          前回の対象を読み込む
        </button>
      </div>
      {previousTargets && (
        <div className="event-tool-row">
          <small>
            参照元「{previousSource && sourceLabel(previousSource, previous)}
            」・有効な対象 {previousTargets.length}人・新規{" "}
            {
              previousTargets.filter((id) => !targets.split(/\s+/).includes(id))
                .length
            }
            人
          </small>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const merged = [
                  ...new Set([
                    ...targets.split(/\s+/).filter(Boolean),
                    ...previousTargets,
                  ]),
                ];
                if (merged.length > 100)
                  throw new Error(
                    "現在の入力と合わせると100人を超えます。対象を確認してください。",
                  );
                setTargetDraft(merged.join("\n"));
                setPreviousRoster(null);
                return "前回の対象を追加しました。確認して保存してください。";
              })
            }
          >
            現在の入力に追加
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (
                targetDraft !== undefined &&
                !window.confirm("編集中の募集対象を置き換えますか？")
              )
                return;
              setTargetDraft(previousTargets.join("\n"));
              setPreviousRoster(null);
            }}
          >
            前回の対象で置き換え
          </button>
        </div>
      )}
      {rosterConflict && (
        <div role="alert">
          <p>
            保存済みの募集対象が変更されました。下の内容と入力を比較してください。
          </p>
          <textarea
            aria-label="最新の募集対象"
            readOnly
            value={settings?.targets.join("\n") ?? ""}
          />
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              setRosterDraft({
                value: targets,
                revision: settings?.revision ?? null,
              })
            }
          >
            最新の対象を確認して編集を続ける
          </button>
        </div>
      )}
      <button
        type="button"
        disabled={
          busy || unique.length > 100 || !rosterVerified || !!rosterConflict || !accepting
        }
        onClick={() =>
          void run(async () => {
            const saved = await scoped<{ targets: string[]; revision: string }>(
              "recruitmentSave",
              {
                revision: rosterDraft
                  ? rosterDraft.revision
                  : settings?.revision,
                targets: unique,
              },
            ).catch((error) => {
              if (error.code === "functions/failed-precondition") {
                setError(
                  "募集案内への同意がないか、無効なIDがあります。対象を確認してください。入力は残っています。",
                );
                return null;
              }
              throw error;
            });
            if (!saved) return "";
            rosterRequest.current++;
            setRosterVerified(false);
            setSettings(
              (current) =>
                current && {
                  ...current,
                  targets: saved.targets,
                  revision: saved.revision,
                },
            );
            setTargetDraft(undefined);
            reloadRoster((n) => n + 1);
            return "募集対象を保存しました。";
          })
        }
      >
        募集対象を保存
      </button>
      {settings && !rosterVerified && (
        <p role="status">
          最新の対象の集計結果を確認できるまで再案内できません。
        </p>
      )}
      {settings && accepting && rosterVerified && settings.missing > 0 && available === 0 &&
        <p>本日は全員に案内済みです。翌日0時（日本時間）から再案内できます。</p>}
      {settings && rosterVerified && (
        <p>
          申込済み {settings.applied}人・不参加 {settings.notComing}
          人・未回答 {settings.missing}人
        </p>
      )}
      <button
        type="button"
        disabled={
          busy ||
          !rosterVerified ||
          !accepting ||
          !settings || !available ||
          targets !== settings.targets.join("\n")
        }
        onClick={() =>
          void run(async () => {
            const r = await scoped<{ sent: number }>("recruitmentRemind", {
              preview: settings?.preview,
            });
            reloadRoster((n) => n + 1);
            return r.sent ? r.sent + "人に案内しました。" : "本日新たに案内できる対象はいません。";
          })
        }
      >
        {rosterVerified
          ? `未回答 ${available} 人に再案内`
          : "未回答者に再案内"}
      </button>
      {settings && targets !== settings.targets.join("\n") && (
        <p>再案内の前に変更を保存するか、対象を再取得してください。</p>
      )}
      <button
        type="button"
        disabled={busy}
        onClick={() =>
          void run(async () => {
            if (
              targetDraft !== undefined &&
              !window.confirm("編集中の募集対象を破棄しますか？")
            )
              return "";
            rosterRequest.current++;
            const updated = await scoped<Recruitment>("recruitmentList");
            setSettings(updated);
            setRosterVerified(true);
            setTargetDraft(undefined);
            return "保存済みの募集対象を再取得しました。";
          })
        }
      >
        編集を破棄して対象を再取得
      </button>
    </details>
  );
}
