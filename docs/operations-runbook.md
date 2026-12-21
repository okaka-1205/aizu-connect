# Aizu Connect 運用・障害対応手順

## 目的と対象

この文書は、Aizu Connect本番環境を一人でも安全に運用し、担当者が増えた場合にも同じ判断ができるようにするための手順です。対象はFirebase Hosting、Authentication、Firestore、Storage、Functions、GitHub Actionsです。個人情報や認証情報をIssue、Actionsログ、公開リポジトリへ貼り付けないでください。

## 日常確認

### 毎日

- GitHubの未解決`ops:uptime` Issueがないことを確認する。
- 利用者からの問い合わせ、通報、管理者案件を確認する。
- Firebase ConsoleでFunctionsの失敗急増や想定外の利用量がないことを確認する。

### 毎週

- 月曜日の週次CIが成功していることを確認する。
- Dependabot PRを確認し、CI成功と変更内容を確認したものだけをマージする。メジャー更新は別PRで動作確認する。
- Firestoreの週次バックアップが成功し、直近のバックアップが存在することを確認する。
- Authentication、Firestore、Storage、Functionsの利用量と請求額を確認する。

### 毎月

- 管理者アカウント、不要な権限、認証済み端末を棚卸しする。
- 本番スモーク手順の主要導線を専用アカウントで確認する。
- バックアップから新しい一時データベースへ復元できることを確認する。復元先を本番`(default)`へ向けない。
- 依存関係の重大な脆弱性、Firebaseの廃止予定機能、GitHub Actionsの警告を確認する。

## 管理者の多要素認証

- 本番の管理者は初回ログイン時にTOTP対応の認証アプリを登録する。QRコードと秘密キーをチャット、Issue、画面共有へ残さない。
- 管理者のメール確認が完了していない場合はMFAを登録しない。
- 端末紛失時は、別の管理者またはFirebaseプロジェクト所有者が本人確認を行ってから解除する。通常の問い合わせだけで解除しない。
- 解除前は必ずプレビューモードで対象メール、UID、登録要素数を確認する。

```bash
GCLOUD_PROJECT=aizu-connect-prod \
npm --prefix functions run admin:reset-mfa -- admin@example.com \
  --use-firebase-cli-credentials

GCLOUD_PROJECT=aizu-connect-prod \
npm --prefix functions run admin:reset-mfa -- admin@example.com \
  --use-firebase-cli-credentials \
  --execute --confirm=RESET_ADMIN_MFA
```

解除処理は登録済み要素を削除し、既存のリフレッシュトークンを失効させる。対象管理者はパスワードで再ログインし、新しい認証アプリを登録する。

## リリース手順

1. PRの必須CIがすべて成功していることを確認する。
2. 変更対象を`hosting`、`functions`、`firestore:rules`、`firestore:indexes`、`storage`に分類する。
3. `npm run release:check`を実行する。
4. 変更した対象だけをFirebaseへデプロイする。
5. 公開URLのHTTP 2xx、ログイン画面、変更した主要導線を確認する。
6. デプロイ時刻、GitコミットID、対象、確認結果をPRまたは非公開の運用記録へ残す。

## 障害対応

### 優先度

| レベル | 例 | 初動目標 |
| --- | --- | --- |
| P0 | 個人情報漏えい、不正な管理者権限、全利用者が利用不能 | 即時に影響拡大を止める |
| P1 | ログイン・申込・チャットなど主要機能が広範囲で失敗 | 30分以内に調査開始 |
| P2 | 一部画面や一部利用者だけの不具合、回避策あり | 当日中に記録・優先度判断 |

### 共通フロー

1. 発生時刻、影響範囲、直前のデプロイ、再現条件を記録する。個人情報は記録へ含めない。
2. GitHub Actions、Firebase Status Dashboard、Functionsログ、Hostingリリース履歴を確認する。
3. 情報漏えいや不正アクセスのおそれがある場合は、通常の復旧より先に[法務・個人情報運用手順](./legal-operations-runbook.md)へ切り替える。
4. 直前のHosting変更が原因なら、Firebase ConsoleのHostingリリース履歴から直前の正常リリースへロールバックする。
5. FunctionsまたはRulesが原因なら、正常だったGitコミットを新しい修正PRとして戻し、影響範囲のテスト後に対象だけを再デプロイする。Git履歴を書き換えない。
6. 復旧後、利用者影響、原因、対応、再発防止、検知できなかった理由を記録する。

## 監視

- `.github/workflows/uptime-monitor.yml`がHostingとFunctionsヘルスチェックを15分ごとに確認する。
- 2回の再試行後もHTTP 2xxとサービス固有の応答を得られない場合、`ops:uptime`ラベルのIssueを1件だけ作成する。
- 復旧を検知するとIssueへ時刻を記録して自動クローズする。
- GitHubのスケジュール実行は遅延・停止する場合があるため、厳密なSLA監視ではない。リポジトリ活動が60日以上ない場合は、Actions画面で定期実行が有効か確認する。
- Issue通知を受け取れるよう、GitHubアカウントの通知設定を有効にする。
- 画面描画に失敗した場合は利用者へ問い合わせ番号が表示され、FunctionsのCloud Loggingへ`Client render error`として記録される。問い合わせ番号でログを検索する。現行画面は本文やスタックを送らず、旧クライアントから届いても記録しない。

### 申込・配信・受付の監視（#241）

Firebaseプロジェクトの運用担当者が一次対応し、不在時はプロジェクト所有者に引き継ぐ。リリース担当者はデプロイ時刻（UTC）、Gitコミット、変更したFunctionsのサービス名とCloud Runリビジョンを運用記録に残す。比較する期間とリビジョンを絞ると、旧リビジョンのログを同じ集計に含めずに済む。Cloud Runのログにサービス名とリビジョンが付く。[Cloud Runのログ](https://docs.cloud.google.com/run/docs/logging)

- `event_operation_v1` は操作名、結果、処理時間、固定の分類コードのみを出力する。申込・受付、アンケート配信／再開／再通知、定期催促、お知らせ配信、メールとWeb Pushを対象とする。ログは回数を数えるためのもので、個々の利用者や対象企画を識別する情報は含まない。
- `rejected` は入力・状態・権限などの想定内の拒否として、障害の失敗率とは別に見る。外部メール事業者の拒否は `failed` に含める。メールとWeb Pushの `accepted` は事業者の受付を表し、端末側の受信確認とは区別する。応答が失われた `unconfirmed` は配信成否が判断できないため調査対象とする。
- `retrying` は再試行の対象を別集計する。同じ通知が複数回試行される場合がある。配信済みの通知数は既存の配信履歴で確認する。
- `event_delivery_backlog_v1` は15分ごとに、30分以上経過した進行中・再試行中の履歴と、予定時刻から30分以上経過した追加アンケートの催促を件数だけ集計する。履歴と催促ジョブは同じ案件を含む場合があるため、合算して件数を解釈しない。集計自体の失敗も同じ識別子で取得できる。

Logs Explorer で次のフィルタを保存し、期間をリリース時刻に合わせる。Cloud Loggingのログ一致アラートにも同じフィルタを使える。[ログフィルタの書き方](https://docs.cloud.google.com/logging/docs/view/logging-query-language) [ログのアラート設定](https://docs.cloud.google.com/logging/docs/alerting/monitoring-logs)

```text
resource.type="cloud_run_revision"
(
  (jsonPayload.telemetry="event_operation_v1"
   AND jsonPayload.outcome=("failed" OR "unconfirmed" OR "retrying"))
  OR
  (jsonPayload.telemetry="event_delivery_backlog_v1"
   AND jsonPayload.outcome=("backlogged" OR "failed"))
)
```

初回の有効化は `deliveryHistory` のコレクショングループインデックスが作成済みになってから対象Functionsを反映し、専用テスト環境で拒否・再試行・復旧のイベントを1件ずつ発生させる。ログの表示を確認してから、Cloud Monitoringで上のフィルタをログ一致アラートとして保存し、運用担当者の通知先を選ぶ。通知先を変えた際は試験環境で受信を確認する。リリースごとの失敗率は、ログバケットでObservability Analyticsが使える場合に次のSQLで集計できる。FROMのログビューと日付範囲は環境に合わせる。[SQL集計の使い方](https://docs.cloud.google.com/logging/docs/analyze/examples)

```sql
WITH operations AS (
  SELECT
    JSON_VALUE(resource.labels.service_name) AS service,
    JSON_VALUE(resource.labels.revision_name) AS revision,
    JSON_VALUE(json_payload.operation) AS operation,
    JSON_VALUE(json_payload.outcome) AS outcome
  FROM `PROJECT_ID.LOCATION.BUCKET_ID.LOG_VIEW_ID`
  WHERE resource.type = 'cloud_run_revision'
    AND JSON_VALUE(json_payload.telemetry) = 'event_operation_v1'
)
SELECT service, revision, operation,
  COUNTIF(outcome IN ('succeeded', 'accepted')) AS completed,
  COUNTIF(outcome IN ('failed', 'unconfirmed')) AS errors,
  COUNTIF(outcome = 'retrying') AS retry_attempts,
  COUNTIF(outcome = 'rejected') AS rejected,
  SAFE_DIVIDE(
    COUNTIF(outcome IN ('failed', 'unconfirmed')),
    COUNTIF(outcome IN ('succeeded', 'accepted', 'failed', 'unconfirmed'))
  ) AS error_rate
FROM operations
GROUP BY service, revision, operation
```

- **申込・受付**では、同じリビジョンで増えた分類コードを確認し、専用アカウントで申込結果と受付反映を確認する。想定外の失敗が続く場合は共通フローで直前のリリースと比較する。
- **配信**では、対象の運用記録と画面の配信履歴にある送信済み数・未送信件数を照合する。アンケートは既存の「未送信の通知を再開」を使用する。メールやWeb Pushで応答が不明な場合は受領記録と事業者側の結果を確認し、同じ通知の再作成や受領記録の削除を避ける。
- **復旧確認**は、申込・受付の操作が成功し、再試行数の増加が止まり、次の15分集計で該当する滞留が解消した時点を記録する。時刻・サービス・リビジョン・影響範囲・対応だけを運用記録に残す。

## バックアップと復元

PITRまたは定期バックアップから作成した一時データベースは、内容を表示せず主要コレクションの件数だけを本番と比較する。

```bash
GCLOUD_PROJECT=aizu-connect-prod npm --prefix functions run backup:verify-restore -- restore-drill-YYYYMMDD --use-firebase-cli-credentials
```

全件数が一致したことを確認してから、一時DBだけ削除する。本番の`(default)`、PITR、定期バックアップは削除しない。

- Firestore `(default)`はPITRを有効にし、直近7日間の任意時点へ復元できる状態を維持する。
- 週次バックアップは毎週日曜日、14日保持とする。バックアップにはFirestoreデータとインデックス構成が含まれるが、TTLポリシーは含まれない。
- バックアップは元DBと同じリージョンに保管され、保存容量と復元には料金が発生する。
- 復元は常に新しいデータベースへ行い、件数、重要ドキュメント、Rules・Index適用計画を確認してから切替を判断する。
- Authenticationユーザー、Storageファイル、Hosting、FunctionsコードはFirestoreバックアップの対象外である。コードはGit、ファイルはStorageの保持方針、認証はFirebaseの運用機能で別途管理する。
- バックアップスケジュールを変更・削除した場合は、理由、実行者、日時を非公開の運用記録へ残す。

## 連絡と記録

- 公開連絡は障害の事実、影響、回避策、次回更新予定だけを簡潔に伝え、推測を書かない。
- セキュリティ・個人情報事故は公開Issueへ記録せず、アクセス制限された運用記録を使う。
- 復旧後24時間以内を目安に振り返りを作成し、再発防止をIssueへ分解する。

## 関連資料

- [本番スモークテスト](./production-smoke-test.md)
- [リリース準備状況](./release-readiness-2026-10-19.md)
- [法務・個人情報運用手順](./legal-operations-runbook.md)
- [法務運用記録テンプレート](./legal-operations-templates.md)

### 配信監視のリリース確認（#349）

配信監視の配置先は東京（asia-northeast1）とする。旧版は us-central1 にあるため、移行時は旧スケジュールを確認し、新旧の定期実行が重ならないようにする。旧処理の正常実行直後に旧スケジュールを一時停止し、東京の監視だけを対象指定してデプロイする。失敗時は新スケジュールを停止し、旧スケジュールを再開する。新しい監視を一度実行して件数とログを確認し、次の定期実行も確認してから旧処理の廃止を判断する。配信処理自体は手動実行しない。

ビルドイメージは両リージョンの gcf-artifacts で利用中の版・切り戻し先・共有利用を確認する。保存の目安は30日とし、既存の保持要件との整合と削除候補をドライランで確認するまでは削除しない。CLIの終了コードに加え関数ごとの作成・更新結果と ACTIVE 状態を確認し、保存ポリシーだけの警告で公開済み処理を再実行しない。

### 負荷試験（#343）

週次・手動実行の event-peak 成果物と実行サマリーを確認する。人数・並列数・実行環境を揃え、直近3回以上の application と application-distributed の p95、再試行件数、失敗率を比較する。集中時だけ悪化したらイベント単位の更新競合を、双方なら実行環境や共通処理を調べる。単発の計測値は本番の合否基準にしない。メール配信の再試行は試行単位の retrying、上限到達は failed として別々に集計する。
