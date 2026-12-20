export type GuideSection = "overview" | "participants" | "answers" | "contact" | "checkin" | "report";

export function FirstEventGuide({
  status,
  openCreate,
  openEvents,
  openSection,
  openMessages,
}: {
  status: string;
  openCreate: () => void;
  openEvents: () => void;
  openSection: (section: GuideSection) => void;
  openMessages: () => void;
}) {
  return (
    <details className="event-tool">
      <summary>はじめてのイベント運営</summary>
      <p>{status}</p>
      <p>例として、定員20人の地域清掃を募集し、当日の参加を確認して活動報告を公開します。</p>
      <ol className="event-tool-stack">
        <li>
          <button type="button" onClick={openCreate}>企画を作成して申請する</button>
          <p>日時・集合場所・定員・申込締切を入力します。持ち物など、申込時に必要な確認は申込フォームの設問に入れます。</p>
        </li>
        <li>
          <button type="button" onClick={openEvents}>イベント一覧で審査状況を確認する</button>
          <p>修正依頼があれば理由を確認して再申請します。公開になれば募集を始められます。</p>
        </li>
        <li>
          <button type="button" onClick={() => openSection("overview")}>募集用リンクとQRを開く</button>
          <p>企画の概要から募集用リンク・QRを共有します。当日の受付QRは受付画面で開きます。</p>
        </li>
        <li>
          <button type="button" onClick={() => openSection("participants")}>参加申請を確認する</button>
          <p>確認待ちの申請と回答を見て、参加を承認します。</p>
        </li>
        <li>
          <button type="button" onClick={() => openSection("answers")}>追加アンケートを作成する</button>
          <p>申込後に必要になった質問に使います。例えば雨天時の予備日の希望を聞くときは、対象と回答期限を確認してから配信します。</p>
        </li>
        <li>
          <button type="button" onClick={() => openSection("contact")}>対象別のお知らせ・問い合わせを開く</button>
          <p>集合場所の変更は対象別のお知らせで伝え、確認が必要なら重要連絡に設定します。個人の事情への返信は個別の問い合わせを使います。</p>
          <p>送信前にイベント名・送信先・人数を確認します。送信結果が不明なときは、お知らせの履歴を確認してから再試行します。</p>
          <button type="button" onClick={openMessages}>メッセージで全体チャットを開く</button>
          <p>服装など、参加者どうしで共有したい質問ややり取りは全体チャットを使います。</p>
        </li>
        <li>
          <button type="button" onClick={() => openSection("checkin")}>当日の受付を開く</button>
          <p>受付QRまたは6桁コードを当日に共有します。読み取れない場合は参加者一覧で対象者を確認し、出欠を修正できます。</p>
        </li>
        <li>
          <button type="button" onClick={() => openSection("report")}>活動報告を作成する</button>
          <p>終了後に出欠を確認し、活動内容をまとめて報告します。</p>
        </li>
      </ol>
    </details>
  );
}
