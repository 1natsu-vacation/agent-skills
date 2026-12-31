# `watch-pr` 仕様書

`watch-pr` は、単一の Pull Request を監視して直交する 5 トラックと評価判定を構造化出力（`schemaVersion: 3`）で返すゼロ依存 Native TypeScript CLI の仕様正本です。

## v2 からの移行

`READY` は監視作業の完了を表す。全 CI 成功やマージ許可は保証しない。GitHub のマージ状態は `tracks.git.mergeGate`、非必須の失敗や停止は `tracks.checks.failed` と `cancelled` を読む。`draft-allowed` の完了は引き続き `READY` で、Draft のマージは不可となる。従来の `checks.status` と `checks:rejected` を廃止する。監視中に同時に成立する状態を単一の値に畳み込まない。

## 1. 実行環境と 3 層アーキテクチャ

- **ランタイム**: Node.js 22.18+（Native TypeScript）および Bun で追加依存なしに動作する。Node 標準モジュール（`node:child_process`、`node:util`）のみを使う。
- **ESM 固定と消去可能構文**: 全モジュールを `.mts` とし、利用先が `"type": "commonjs"` でも独立実行できる。`enum`・`namespace`・コンストラクタ引数プロパティを使わず、`import type` を明示する。
- **厳格な 3 層分離**:
  1. **ドメイン / プロトコル / スキーマ層（`types.mts`）**: 特定プロバイダへ依存しない純粋な型定義を置く。`PrContext`、`PrRepoRef`、`PrTarget`、`PullRequestFacts`、`ChecksSnapshot`、`ReviewThread`、`PrProvider`、`PrTracks`、`ReadyTracks`、`PrReason`、`ExitCode`、イベント型を定義する。
  2. **プロバイダアダプタ層（`adapters/github.mts`）**: `PrProvider` を `gh` CLI 経由で実装する `GhPrProvider`。外部コマンド実行、境界パース、ページネーション、エラー分類を担う。
  3. **ポリシー / 描画 / CLI 層（`policy.mts`、`render.mts`、`cli.mts`、`watch-pr.mts`）**: 評価・ポーリング・描画・CLI 制御を担う。`policy.mts` は GitHub アダプタを import しない。

## 2. CLI 引数契約

```text
watch-pr.mts [--once | --watch] [--pr <number>] [-R|--repo <[HOST/]OWNER/REPO>]
                    [--interval <seconds>] [--timeout <seconds>]
                    [--max-query-errors <count>] [--allow-draft] [--pretty] [-h|--help]
```

| オプション                       | 既定値                       | 制約・挙動                                                                                                                 |
| -------------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `--once`                         | `false`                      | 1 回だけ評価し、全モード共通の終端イベントと終了コード（待機時は `WAITING` / `6`）を出して終了する。`--watch` と併用不可。 |
| `--watch`                        | `true`（省略時）             | 終端イベントまで監視ループを実行する。`--once` と併用不可。                                                                |
| `--pr <number>`                  | 省略（現在ブランチから推論） | 正の整数（先頭 `#` 許容）。                                                                                                |
| `-R, --repo <[HOST/]OWNER/REPO>` | 省略                         | 2 または 3 セグメント、先頭 `-`・空白・`.`/`..` セグメント不可。指定時は `--pr` 必須。                                     |
| `--interval <seconds>`           | `120`                        | 正の有限数（`> 0`、上限 `MAX_DURATION_SECONDS`）。ポーリング間隔。                                                         |
| `--timeout <seconds>`            | `0`                          | 0 以上の有限数（`>= 0`、上限 `MAX_DURATION_SECONDS`）。`0` は無制限。                                                      |
| `--max-query-errors <count>`     | `5`                          | 正の整数（`>= 1`）。`--watch` での連続一時エラー上限。                                                                     |
| `--allow-draft`                  | `false`                      | `--once` と `--watch` の両方で `Draft PR` を `eligibility:draft` 停止の対象外にする。                                      |
| `--pretty`                       | `false`                      | JSON ではなく人間向け要約を出力する（詳細項目を省くためエージェント実行では指定しない）。                                  |
| `-h, --help`                     | `false`                      | ヘルプを標準出力へ出して接続せず終了コード `0` で終了する。                                                                |

不正な引数、未知オプション、位置引数、`--once` と `--watch` の併用、`--repo` の `--pr` なし指定は標準出力へ何も書かず、標準エラーへ `error: <message>` を出して終了コード `64` で終了する。

## 3. GitHub プロバイダアダプタ契約（`adapters/github.mts`）

全外部呼び出しは `spawn` のストリーミング受信で実行する。タイムアウトは既定 30,000 ms（共有デッドライン残余で短縮、`MAX_TIMEOUT_MS = 2_147_483_647` 上限）で `SIGTERM` を送り、2,000 ms 後に `SIGKILL` で終了させる。

1. **`pullRequest(target, options)`**:
   - `gh pr view [pr] [-R repo]` で取得する。`PR_VIEW_FIELDS` には `baseRefOid`・`headRefOid`・`potentialMergeCommit` を含める。旧版の gh が JSON フィールドに未対応の場合は URL で対象を解決して GraphQL で同じ情報を取得し、以後も GraphQL を使う。
   - `url` を `parsePrUrl` で厳密検証（`https://<host>/<owner>/<repo>/pull/<number>`）して `PrContext` を抽出する。`github.com` を含むすべての `gh api` 呼び出しへ `--hostname <host>` を付ける。継続の `gh pr view` には `-R <repoSlug(context)>` を自動付与する。
   - `headRepository` と `headRepositoryOwner` から `headRepo`（`PrRepoRef | null`）を構築する（削除済みフォーク等で `null` の場合は `null`）。`headRepo` は出力メタデータ専用とし、以降の監視や API 取得には常に `context`（PR 側リポジトリ）を使う。
   - `mergeStateStatus` は Git の `reportedState` に保存する。Checks の失敗や拒否の推測には使わない。
   - `mergeability` は `CONFLICTING` / `DIRTY` → `"conflicts"`、`BEHIND` → `"behind"`、`UNKNOWN` → `"computing"`、`BLOCKED` → `"blocked"` へ変換する。`CLEAN` / `DRAFT` / `HAS_HOOKS` / `UNSTABLE` は `"clean"` とする。
   - `approvalState` は `APPROVED` → `"approved"`、`REVIEW_REQUIRED` → `"review-required"`、`CHANGES_REQUESTED` → `"changes-requested"` とする。`null` または `""` は `"none"` へ正規化する。
   - `lifecycle` は `state === "MERGED"` または `mergedAt !== null` → `"merged"`、`state === "CLOSED"` → `"closed"`、それ以外 → `"open"` とする。
2. **`reviewThreads(context, prAuthorLogin, options)`**:
   - `reviews.totalCount`・`comments.totalCount`・`reviewThreads(first: 100, after: $after)` を終端まで取得する（`REVIEW_THREADS_QUERY`、重複カーソルは `missing-key`）。
   - `!isResolved` のスレッドだけを残し、先頭コメント（`comments(first: 1)`）から `isBot` を判定する。`author.__typename === "Bot"`、または `User` 以外かつ `login` 末尾が `[bot]`（大文字と小文字を区別しない）なら `true` とする。
   - `awaitingResolution` は次の全条件を満たすときだけ `true` とする。`prAuthorLogin !== null`、`lastComment !== null`、`!lastComment.isBot`、および `lastComment.authorLogin` と `prAuthorLogin` の一致（大文字と小文字を区別しない）。
3. **`checks(context, headRefOid, options, comparisonOid)`**:
   - HEAD と、存在すればテストマージコミットの `statusCheckRollup` を OID ごとに取得する。[GitHub の評価元](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks#conflicts-between-head-commit-and-test-merge-commit)に従い、テストマージにチェックがあればそちらを評価元とする。それ以外は HEAD を使う。各取得元の OID・生の集約状態・評価対象かどうかを `sources` に記録する。
   - `contexts(first:100, after:$after)` を終端まで読む。最初のページの null rollup は 0 件。継続時の null、コミット欠落、不明なノード、カーソル循環、同一取得元の ID 重複、総数・種別件数の不足は取得エラー。ページ間で集約や件数が変わった観測は判定に使わず、再観測する。
   - `CheckRun` と `StatusContext` は `id`・`sourceOid`・`reportedState` を保持する。PR 番号を渡した `isRequired` を `reportedRequired` に保存し、評価元と合わせて有効な必須性 `requirement`（`required` / `optional` / `unknown`）を得る。評価元以外の HEAD の実行も監視するが、必須判定には使わない。取得元をまたぐ同一 ID は評価元を優先する。同名の実行をまとめず、再実行後の一覧は毎回取り直す。
   - `CheckRun` の実行中・待機中は `pending` とする。完了時は `SUCCESS` → `passed`、`NEUTRAL` / `SKIPPED` → `skipped`、`CANCELLED` → `cancelled` とする。`FAILURE` / `TIMED_OUT` / `STARTUP_FAILURE` / `ACTION_REQUIRED` → `failed`。その他は `unknown` とする。
   - `StatusContext` は `PENDING` / `EXPECTED` → `pending`、`SUCCESS` → `passed`、`ERROR` / `FAILURE` → `failed`、その他は `unknown`。評価元の集約値も同じ対応で成功だけ `clean` とする。監視対象のいずれかで集約が進行中なら、評価元によらず `rollupState` を `pending` とする。状態別件数は取得できた種別ごとに照合し、各取得元で集約成功と個別の失敗・キャンセルの矛盾も検出する。
   - Open / Draft で終端候補になったら、チェック全件・レビュースレッド・PR 情報を再取得する。チェックの並び順だけの違いは無視し、HEAD・ベース・評価元・状態などに変化があれば `WAITING`（`snapshot:changing`）とする。通常の変化は取得エラー回数に含めない。未登録の将来のチェックは予測しない。
4. **`viewerLogin(host, options)`**:
   - `gh api user --hostname <host>`（`github.com` 含む）で実行ユーザーを取得し、ホスト単位でインスタンス内にキャッシュする。
   - `401` / `403` などの非リトライエラー時は `null` を返してキャッシュし、一時エラーは上位へ伝播させる。

### エラー分類（`QueryFailure`）

| `kind`                | `retryable` | 発生条件                                                                                                                            |
| --------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `command-spawn`       | `false`     | `gh` の起動失敗（`ENOENT` / `EACCES` 等）                                                                                           |
| `invalid-context-url` | `false`     | PR URL の形式不正                                                                                                                   |
| `command-timeout`     | `true`      | コマンド実行または共有デッドライン超過                                                                                              |
| `json-parse`          | `true`      | 標準出力の JSON パース失敗                                                                                                          |
| `missing-key`         | `true`      | 必須フィールド欠落・型異常・重複カーソル                                                                                            |
| `graphql-error`       | 条件付き    | GraphQL `errors` が返却（`NOT_FOUND` / `FORBIDDEN` / `INSUFFICIENT_SCOPES` かつレート制限でない場合や恒久 stderr 一致時は `false`） |
| `command-exit`        | 条件付き    | 非 0 終了（未認証・401・403・404・PR/リポジトリ解決不可などの恒久エラー時は `false`、レート制限時は `true`）                        |

## 4. スナップショット取得と 5 つの直交トラック

`readSnapshot` は `provider.pullRequest` 実行後に `onContext` でコンテキストを確定し、`merged` または `closed` なら残りの呼び出しを省略して短絡する。`Open PR` / `Draft PR` では `headRefOid !== null` を検証したうえで `reviewThreads`・`checks`・`viewerLogin` を `Promise.allSettled` で並列取得する。初回と終端候補の再取得のどちらも複数失敗時は **予期しない例外 > 恒久 `WatcherQueryError` > 一時 `WatcherQueryError`** の順で代表エラーを送出する。

`evaluatePr` は `Open PR` / `Draft PR` の事実から互いに独立な 5 トラックを構築する。

| トラック      | フィールド / 状態値                                                                                                        |
| ------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `eligibility` | `ownership: "self" \| "other" \| "unknown"`、`viewerLogin: string \| null`、`draft: "ready" \| "draft" \| "draft-allowed"` |
| `git`         | `status`、`reportedState`、`mergeGate`（`allowed` / `blocked` / `unknown`）                                                |
| `checks`      | `all`、`failed`、`pending`、`cancelled`、`skipped`、`unknown`、`rollupState`、`sources`、`changing`、`inconsistent`        |
| `comments`    | `status: "clear" \| "actionable" \| "awaiting-resolution"`、`actionable`、`awaitingResolution`                             |
| `approvals`   | `status: "approved" \| "none" \| "review-required" \| "changes-requested"`                                                 |

- `eligibility.ownership`: `authorLogin` と `viewerLogin` がともに非 `null` で大文字・小文字を区別せず一致すれば `"self"` とする。どちらかが `null` なら `"unknown"`、不一致なら `"other"` とする。
- `git.mergeGate`: Draft は `blocked`。その他は Git が計算中なら `unknown`、`clean` なら `allowed`、残りは `blocked`。実際のマージ成功や実行権限は保証しない。
- `checks`: 各一覧は互いに独立して非空になり得る。集約失敗だけから個別の必須失敗を推測しない。
- `comments`: `!awaitingResolution` を `actionable`、`awaitingResolution` を `awaitingResolution` へ分ける。`actionable` 非空なら `actionable`、それ以外で `awaitingResolution` 非空なら `awaiting-resolution`、両方空なら `clear` とする。

## 5. 7 段階評価（`evaluatePr`）と終了コード

`evaluatePr(snapshot, allowDraft)` は次の 7 ステップを上から順に評価する。`Open PR` / `Draft PR` では 5 トラックすべてを評価結果の `tracks` へ保持する。

判定中の更新を検出した場合は以下に進まず `snapshot:changing` で再観測する。

1. **ライフサイクル短絡**: `merged` → `MERGED`（`reasons: []`）、`closed` → `CLOSED`（`reasons: ["lifecycle:closed"]`）。
2. **適格性ゲート**: `ownership !== "self"` なら `"eligibility:not-pr-author"`、`draft === "draft"` なら `"eligibility:draft"` を収集し、1 つ以上あれば `NEEDS_HUMAN`。
3. **Git 計算待ち**: `git.status === "computing"` → `WAITING`。個別チェックまたは集約状態も進行中なら `["git:computing", "checks:pending"]`、それ以外は `["git:computing"]`。
4. **要対応ブロッカー（先行失敗優先）**: 他チェックが `pending` でも待たず、`git:conflicts`・`git:behind`・`comments:actionable`・必須の実失敗 `checks:failing` を収集する。1 つ以上あれば `ACTION_REQUIRED`。
5. **チェック完了待ち**: 個別チェックまたは集約状態が進行中なら `WAITING`（`reasons: ["checks:pending"]`）。
6. **チェック後 Human ゲート**: 必須キャンセルは `checks:cancelled`、未知の状態・異常結果の必須性不明・個別結果と整合しない集約は `checks:unverified` を積む。 `comments.status === "awaiting-resolution"` で Bot スレッドを含みかつ `checks.skipped` が 1 件以上あるときは `comments:unverified-bot-threads` を積む。人間スレッドがあるか `checks.skipped` が 0 件のときは `comments:awaiting-resolution` を積む。さらに `approvals:review-required`・`approvals:changes-requested`・`git:blocked` を収集し、1 つ以上あれば `NEEDS_HUMAN`。
7. **準備完了**: 全トラックが `ReadyTracks` 条件を満たすことを検証して `READY`（`reasons: []`）を返す。条件は `ownership: "self"`、`draft !== "draft"`、`git: "clean"`、監視対象の完了、`comments: "clear"`、`approvals: "approved" | "none"` とする。

### 全 17 種 `PrReason` と終了コード一覧

- **Lifecycle（1）**: `lifecycle:closed`
- **WaitingReason（3）**: `snapshot:changing`、 `git:computing`、`checks:pending`
- **ActionReason（4）**: `git:conflicts`、`git:behind`、`comments:actionable`、`checks:failing`
- **HumanReason（9）**:
  - チェック: `checks:cancelled`、`checks:unverified`
  - 適格性・コメント: `eligibility:not-pr-author`・`eligibility:draft`・`comments:awaiting-resolution`・`comments:unverified-bot-threads`
  - 承認・Git: `approvals:review-required`・`approvals:changes-requested`・`git:blocked`

| 終了コード | 終端イベント `kind` | 意味                                                                  |
| ---------- | ------------------- | --------------------------------------------------------------------- |
| `0`        | `READY` / `MERGED`  | `--help`、または両モードで監視完了・`Merged PR`                       |
| `2`        | `ACTION_REQUIRED`   | 両モードで自律対応可能なブロッカーを検出                              |
| `3`        | `NEEDS_HUMAN`       | 両モードで適格性ゲートまたは人手判断ゲートにより停止                  |
| `4`        | `CLOSED`            | 両モードで未マージの `Closed PR` を確認                               |
| `5`        | `TIMEOUT`           | `--watch` で `--timeout` 超過（待機中または一時エラー継続中）         |
| `6`        | `WAITING`           | `--once` で計算中・チェック進行中・観測中の更新                       |
| `7`        | `ERROR`             | `--once` 取得失敗、`--watch` 恒久エラー、または連続一時エラー上限到達 |
| `64`       | なし（stderr のみ） | CLI 引数不正                                                          |

## 6. ポーリング・タイムアウト・リトライ契約

- **単調時計と共有デッドライン**: 時刻計測は `performance.now()` を使う。`--timeout > 0` 時は開始時刻から単一の `deadlineMs` を算出し、プロバイダ呼び出し（`min(30_000, remainingMs)` 制限）と待機スリープで共有する。
- **32-bit `setTimeout` 分割**: `sleepMs` は `MAX_TIMEOUT_MS`（`2_147_483_647` ms）単位で分割待機し、長時間指定時の即発火を防ぐ。
- **コンテキスト固定とキャッシュ**: `--watch` では初回 `pullRequest` 成功時にターゲットを `{ kind: "context", context }` へ固定し、別 PR への乗り移りを防ぐ。`viewerLogin` もホスト単位でウォッチループ内にキャッシュする。
- **監視間隔**: 初回はすぐに取得し、待機判定のたびに `interval` 秒待つ。重複出力を省いた回も期限を確認し、期限内なら監視を続ける。
- **失敗時の挙動**:
  - `--once`: 一時エラーでもリトライせず即座に `ERROR`（終了コード `7`, `failures: 1`）を返す。
  - `--watch` 恒久エラー（`!failure.retryable`）: 即座に `ERROR`（終了コード `7`）を返す。
  - `--watch` 一時エラー: 期限超過なら `TIMEOUT`（終了コード `5`, `failure` 付き）、`failures >= maxQueryErrors` なら `RETRY` を出さず `ERROR`（終了コード `7`）を返す。それ以外は `RETRY` を出力し、`min(max(interval, 60) * 2^(failures - 1), 300)` 秒（残りデッドラインで上限切り詰め）待機後に再試行する。既定の再試行間隔は 120、240、300、300 秒。成功で `failures` を `0` へ戻す。

## 7. `schemaVersion: 3` JSON / NDJSON 出力契約

既定出力は 1 イベント 1 行のコンパクト JSON（`--watch` は NDJSON ストリーム）で、次の共通エンベロープを持つ。`--pretty` 指定時は `renderPretty` により 4 トラック表・`Eligibility`・`Outcome`・`Reasons` と制御文字エスケープ済みサマリーを出力する（一部情報を省略するためエージェントは使わない）。

```json
{
  "schemaVersion": 3,
  "sequence": 1,
  "observedAt": "2026-12-08T00:00:00.000Z",
  "mode": "once | watch",
  "kind": "READY | MERGED | ACTION_REQUIRED | NEEDS_HUMAN | CLOSED | TIMEOUT | WAITING | ERROR | RETRY",
  "terminal": true,
  "exitCode": 0
}
```

同一の `--watch` 実行内で `pr` と `reasons` が同じ `WAITING` が連続した場合、NDJSON と `--pretty` の両方で最初の 1 件だけを出力する。`RETRY` は毎回出力し、復旧直後の `WAITING` も出力する。終端イベントは省略しない。`sequence` は出力イベントに対して 1 から連番を振る。

- **進捗イベント（`terminal: false`, `mode: "watch"`, `exitCode` なし）**:
  - `WAITING`: `pr`（`PrContext`）, `reasons`（非空 `WaitingReason[]`）
  - `RETRY`: `failure`（`QueryFailure`）, `consecutiveFailures`, `retryInSeconds`
- **終端イベント（`terminal: true`）**:
  - `READY`（`mode: "once" | "watch"`, `exitCode: 0`）: `pr: OpenPrMetadata`, `tracks: ReadyTracks`, `reasons: []`
  - `MERGED`（`mode: "once" | "watch"`, `exitCode: 0`）: `pr: ClosedPrMetadata`, `reasons: []`
  - `ACTION_REQUIRED`（`mode: "once" | "watch"`, `exitCode: 2`）: `pr: OpenPrMetadata`, `tracks: PrTracks`, `reasons: NonEmpty<ActionReason>`
  - `NEEDS_HUMAN`（`mode: "once" | "watch"`, `exitCode: 3`）: `pr: OpenPrMetadata`, `tracks: PrTracks`, `reasons: NonEmpty<HumanReason>`
  - `CLOSED`（`mode: "once" | "watch"`, `exitCode: 4`）: `pr: ClosedPrMetadata`, `reasons: ["lifecycle:closed"]`
  - `TIMEOUT`（`mode: "watch"`, `exitCode: 5`）: 待機時は `pr: PrContext` と `reasons: NonEmpty<WaitingReason>`。エラー継続時は `pr?: PrContext`・`reasons: []`・`failure: QueryFailure`。
  - `WAITING`（`mode: "once"`, `exitCode: 6`）: `pr: OpenPrMetadata`, `tracks: PrTracks`, `reasons: NonEmpty<WaitingReason>`
  - `ERROR`（`mode: "once" | "watch"`, `exitCode: 7`）: `failures`, `failure: QueryFailure`

## 8. 型レベル不変条件（`tests/1natsu-pr-steward/types.compile.ts`）

`@ts-expect-error` により次の不正状態がコンパイル不能であることを検証する。

- ブランド型 `PrNumber` への素の `number` 代入
- `ownership: "other"` / `"unknown"` または `draft: "draft"` を含む `ReadyTracks`
- `git.status` が `"conflicts"` / `"behind"` / `"computing"` / `"blocked"` の `ReadyTracks`
- 進行中・必須の失敗・必須キャンセルを含む `ReadyTracks`
- `comments.actionable` または `comments.awaitingResolution` が非空の `ReadyTracks`
- `approvals.status` が `"review-required"` / `"changes-requested"` の `ReadyTracks`
- 非 `0` の `exitCode` または `schemaVersion: 1` を持つ `READY` 終端イベント
- `exitCode: 0` を持つ `--once` の `WAITING` 終端イベント、および `terminal: true` を持つ `--watch` の `WAITING` 進捗イベント

## 9. 設計判断メモ（ADR）

- **他人の PR に対する書き込み停止と全トラック読み取りの両立**: `evaluatePr` のステップ 2 で `eligibility.ownership !== "self"` を `NEEDS_HUMAN`（`eligibility:not-pr-author`）として停止する。これにより他者 PR や実行ユーザー未特定（`"unknown"`）の PR に対する書き込み系の自律ループを防ぐ。一方で `readSnapshot` と `evaluatePr` は `tracks` 全体を組み立てて出力に含めるため、`--once` による状態確認や概況報告は妨げない。
- **プロバイダ非依存コアとアダプタの分離**: GitHub 固有の `gh` 呼び出し、GraphQL クエリ、`mergeStateStatus` や `[bot]` 判定は `adapters/github.mts` に閉じ込める。これにより `policy.mts` と `types.mts` を純粋関数と固定フェイクで高速かつ決定論的に検証できる。
- **`--settle` 待機バッファの不採用**: 判定直後に固定秒数を待つ `--settle` バッファは、実運用でレースが観測されるまで導入しない。`git:computing`（`UNKNOWN`）と `checks:pending` のポーリングで `READY` 誤報を防ぐ方針を維持する。
