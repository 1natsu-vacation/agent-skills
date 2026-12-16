# `watch-pr` 仕様書

`watch-pr` は、単一の GitHub PR のマージ可否を監視し、構造化判定を返すゼロ依存 Native TypeScript CLI の仕様正本です。

## 1. 実行環境とモジュール構成

- **ランタイム**: Node.js 22.18+（Native TypeScript）および Bun に対応する。外部パッケージ依存を持たず、Node 標準モジュール（`node:child_process`、`node:util`）のみを使う。
- **ESM 固定**: 全モジュールを `.mts` とし、配布先プロジェクトの `package.json` が `"type": "commonjs"` でも独立実行できる。
- **構文制約**: Node Native TypeScript で実行可能な消去可能構文（erasable syntax）のみを使う（`enum`・`namespace`・コンストラクタ引数プロパティを禁止し、型 import は `import type` で明示する）。
- **ファイル構成**:
  - `watch-pr.mts`: `+x` 実行可能エントリポイント（`#!/usr/bin/env node`）。`cli.mts` の `main` を呼び出し `process.exitCode` を設定する。
  - `types.mts`: ドメイン型、ブランド型（`PrNumber`）、証明型（`NonEmpty<T>`、`ReadyPr`、`GitHubMergeAssessment`）、イベント型、`ExitCode`。
  - `github.mts`: `gh` CLI 経由の原則 3 呼び出し（必要時のみ遅延実行ユーザー取得）、fail-closed 境界パーサー、カーソルページネーション、一時/恒久エラー分類。
  - `policy.mts`: 純粋状態機械（`assessGitHubMerge`、`readSnapshot`、`classifyPr`）および単調時計によるポーリングループ（`runOnce`、`runWatch`）。
  - `render.mts`: コンパクト JSON/NDJSON 出力（`renderJson`）と人間向け整形出力（`renderPretty`）。
  - `cli.mts`: 引数パーサー（`parseArgs`）、32-bit `setTimeout` 分割スリープ、実行制御（`main`）。

## 2. CLI 引数契約

```text
watch-pr.mts [--once | --watch] [--pr <number>] [-R|--repo <[HOST/]OWNER/REPO>]
             [--interval <seconds>] [--timeout <seconds>]
             [--max-query-errors <count>] [--allow-draft] [--pretty] [-h|--help]
```

| オプション | 既定値 | 制約・挙動 |
|---|---|---|
| `--once` | `false` | 1 回だけスナップショットを取得し `SNAPSHOT` を出力して終了する。`--watch` と同時指定は不可。 |
| `--watch` | `true`（省略時） | 終端判定まで監視ループを実行する。`--once` と同時指定は不可。 |
| `--pr <number>` | 省略（現在ブランチから推論） | 正の整数（先頭 `#` 許容）。 |
| `-R, --repo <[HOST/]OWNER/REPO>` | 省略 | `gh` 標準形式（2 または 3 セグメント、先頭 `-`・空白不可）。指定時は `--pr` を必須とする。 |
| `--interval <seconds>` | `60` | 正の有限数（`> 0`）。ポーリング間隔（秒）。 |
| `--timeout <seconds>` | `0` | 0 以上の有限数（`>= 0`）。`0` は無制限。 |
| `--max-query-errors <count>` | `5` | 正の整数（`>= 1`）。`--watch` での連続一時エラー上限。 |
| `--allow-draft` | `false` | `--watch` で Draft PR を `draft-pr` マージゲート停止にしない。 |
| `--pretty` | `false` | JSON/NDJSON ではなく人間表示用の省略テキストを出力する（詳細項目を省くため、エージェント実行では指定しない）。 |
| `-h, --help` | `false` | ヘルプを標準出力へ出して GitHub へ接続せず終了コード `0` で終了する。 |

不正な引数・未知オプション・余剰位置引数・`--once` と `--watch` の併用・`--repo` の `--pr` なし指定は、標準出力へ何も書かず標準エラーへ `error: ...` を出力し、終了コード `64`（`EX_USAGE`）で終了する。

### 意図的に持たない機能

- `--owner` / `--hostname` / 自前 `git remote` パーサー（`-R` と `url` 抽出に統一）
- `--stack` / `--queued-stack` / `--stack-prs` / `--sweep-interval`（単一 PR 専任）
- `--settle` / `--out` / `--full-bodies`
- `databaseId` / `fullDatabaseId`、レビュー本体（`reviews.body`）や Issue コメント本文（`comments.body`）の取得・抜粋（スレッド先頭・末尾のインラインコメント本文のみ取得し、`--pretty` 表示で 140 文字へ整形する）
- `gh pr checks` 二重経路・`commits(last: 50)` クエリ
- 既知 Bot 名ハードコード・レート制限正規表現・特定レビューツール決め打ち

## 3. 最小外界疎通（原則 3 呼び出し）と fail-closed パーサー

外界疎通は原則として `gh` CLI 経由の次の 3 呼び出しに限定する（他者返信の Bot スレッド判定が必要なときのみ、遅延で 4 呼び出し目を最大 1 回追加する）。全サブプロセスは `spawn` ストリーミング（1MB 超出力対応）＋タイムアウト強制終了（`SIGTERM` 後猶予を経て `SIGKILL`）で実行する。

1. **PR 基本事実取得（コンテキスト解決兼用）**:
   `gh pr view [pr] [-R repo] --json number,url,state,isDraft,mergeable,mergeStateStatus,reviewDecision,headRefOid,headRefName,baseRefName,author,mergedAt`
   - `url`（`https://<host>/<owner>/<repo>/pull/<number>`）から `PrContext`（`host`, `owner`, `repo`, `number`）を抽出し、以降のポーリングは解決済みコンテキストへ固定する。GHES（`host !== "github.com"`）では GraphQL 呼び出しへ `--hostname <host>` を自動付与する。
   - `reviewDecision === ""` のみ `null` に正規化し、未知列挙値は fail-closed で拒否する。
   - `state === "MERGED"`（または `mergedAt !== null`）および `state === "CLOSED"` のときは、呼び出し 2・3 を省略して即短絡する。
2. **GraphQL `REVIEW_THREADS_QUERY`**:
   - `reviewThreads(first: 100, after: $after)` をカーソル終端まで単純ページネーションする。取得項目は `id`（`PRRT_...`）・`isResolved`・`isOutdated`・`path`・`line`・先頭コメント（`comments(first: 1)` と `totalCount`）・末尾コメント（`lastComments: comments(last: 1)`）とする。
   - 同クエリ内で `reviews { totalCount }` と `comments { totalCount }` を併せて取得する。
   - GraphQL レスポンスに `errors` が含まれる場合、`NOT_FOUND` / `FORBIDDEN` / `INSUFFICIENT_SCOPES` は恒久エラー、それ以外は一時エラーとして失敗させる。
3. **GraphQL `CHECK_ROLLUP_QUERY`**:
   - `repository.object(oid: $oid)` に `headRefOid` をピン留めし、`statusCheckRollup.state` と `contexts(first: 100, after: $after)` をカーソル終端まで取得する。対象ノードは `CheckRun`（`name` / `status` / `conclusion` / `detailsUrl` / `title`）と `StatusContext`（`context` / `state` / `description` / `targetUrl`）とする。
   - `statusCheckRollup === null` は 1 ページ目（`after === null`）のみ CI 0 件として正常扱い（`headRollupState: null`, `checks: []`）とする。継続ページ（`after !== null`）の `null` や `repository.object === null` は一時エラーで fail-closed とする。
4. **遅延実行ユーザー取得（`gh api user`、必要時のみ最大 1 回）**:
   - 未解決の Bot スレッドのうち、最終コメントが非 Bot の人間かつ `prAuthorLogin` 以外で、スレッド開始者自身でもないものが 1 件以上存在するときだけ `gh api user`（GHES 時は `--hostname <host>` 付与）を実行する。
   - `--watch` 中の解決結果はホスト単位でプロセス内にキャッシュし、2 巡目以降は再取得しない。`401` / `403`（App トークンや `GITHUB_TOKEN` 等）の恒久エラー時は `actorLogin: null` へ安全にフォールバックし、一時エラーは上位へ伝播させて再試行する。

### 境界正規化ルール

- **Bot 判定（`isBot`）**: `author.__typename === "Bot"`、または `author.__typename !== "User"` かつ `author.login` が `[bot]` で終わる場合（大文字・小文字を区別しない）のみ `true` とする。
- **クローズ待ち判定（`awaitingResolution`）**: 未解決スレッドのうち、次のすべてを満たす場合のみ `true` とする。
  1. `isBot === true`（人間レビュワーのスレッドは絶対に除外しない）
  2. `commentCount >= 2`
  3. `lastComment !== null` かつ `!lastComment.isBot`（Bot 自身の再反論等を除外）
  4. `lastComment.authorLogin` が `prAuthorLogin` または（遅延取得した）`actorLogin` と一致（大文字・小文字を区別しない）
  5. `lastComment.authorLogin` が `firstComment.authorLogin` と一致しない（Bot 自身の自己スレッド除外）
- **人間引継ぎ判定（`humanHoldReason`）**: Bot 開始の未解決スレッド（`commentCount >= 2`）で、開始者・PR 作成者・取得済み実行者のいずれでもない人間が最後に返信したとき設定する。
  - `actorLogin !== null` のとき（実行ユーザー特定済みで本人でも PR 作成者でもない返信）→ `"third-party-reply"`
  - `actorLogin === null` のとき（実行ユーザー未特定）→ `"actor-unavailable"`
  - 上記以外 → `null`
- **Check 分類（fail-closed）**:
  - `CheckRun`: `status !== "COMPLETED"` は `pending`、`conclusion === "SUCCESS"` は `passed` とする。`NEUTRAL` / `SKIPPED` は `skipped`（`name`・`title` 保持）、未知値や `null` を含むその他すべては `failed` とする。
  - `StatusContext`: `state === "PENDING" | "EXPECTED"` → `pending`、`state === "SUCCESS"` → `passed`、その他すべて → `failed`。
  - 未知 `__typename` ノードは無視する。

## 4. 状態機械・優先順位・終了コード契約

### `GitHubMergeAssessment` と `CiState`

| `mergeStateStatus` | `headRollupState` | `GitHubMergeAssessment` |
|---|---|---|
| `BLOCKED` | `ERROR` / `FAILURE` | `refused` |
| `BLOCKED` | `PENDING` / `EXPECTED` / `SUCCESS` / `null` | `allowed`（`basis: "rollup"`） |
| その他すべて | 任意 | `allowed`（`basis: "merge-state"`） |

`CiState` は次の優先順で判定する。

1. `failed` が 1 件以上 → `ci-failing`
2. `github.kind === "refused"` → `ci-github-rejected`
3. `pending` が 1 件以上、または `headRollupState` が `PENDING` / `EXPECTED` → `ci-pending`
4. 上記以外 → `ci-clean`（型レベルで `failed: []`、`pending: []`、`github: GitHubMergeAllowed`、`headRollupState: Exclude<RollupState, "PENDING" | "EXPECTED">` を保証）

### 単一 PR 判定（`classifyPr`）の優先順位

1. **マージ済み**: `snapshot.kind === "merged"` → `merged`（`--watch` 終了コード `0`、GraphQL 呼び出し前に短絡）
2. **未マージ終了（終了コード `6`、GraphQL 呼び出し前に短絡）**: `snapshot.kind === "closed"` → `closed-without-merge`
3. **コンフリクト / ベース遅れ（終了コード `2`）**:
   - `mergeable === "CONFLICTING"` または `mergeStateStatus === "DIRTY" | "CONFLICTING"` → `merge-conflicts`
   - `mergeStateStatus === "BEHIND"` → `behind-base`
4. **要対応の未解決スレッド（終了コード `3`）**:
   - `threads.filter((t) => !t.awaitingResolution && t.humanHoldReason === null)` が 1 件以上 → `review-threads`
5. **CI 失敗（終了コード `4`）**:
   - `ci.kind === "ci-failing"` または `ci.kind === "ci-github-rejected"` → `failing-checks`
6. **即時マージゲート（終了コード `6`、CI `pending` を待たず即停止）**:
   - `!allowDraft` かつ（`isDraft` または `mergeStateStatus === "DRAFT"`）→ `draft-pr`
   - `reviewDecision === "CHANGES_REQUESTED"` → `changes-requested`
7. **待機（`--watch` では `WAITING` 出力後にポーリング継続、期限超過で終了コード `5`）**:
   - `ci.kind === "ci-pending"` → `pending-checks`（`pending` 非空時）または `pending-rollup`
   - `mergeable === "UNKNOWN"` または `mergeStateStatus === "UNKNOWN"` → `mergeability-unknown`（`READY` 誤報禁止）
8. **チェック完了後マージゲート（終了コード `6`）**:
   - `reviewDecision === "REVIEW_REQUIRED"` → `review-required`
   - `mergeStateStatus === "BLOCKED"` → `merge-blocked`
   - `threads.filter((t) => t.humanHoldReason !== null)` が 1 件以上 → `bot-thread-handoff`（`threads` に該当スレッドを付与）
9. **マージ準備完了（終了コード `0`）**:
   - `ReadyPr`（`proof` 付き）を生成して `READY` を返す。

### 終了コード一覧

| 終了コード | 意味 |
|---|---|
| `0` | `--help`、`--once` 成功（`SNAPSHOT`）、`--watch` の `READY` または `MERGED` |
| `2` | `BLOCKER`: `merge-conflicts` または `behind-base` |
| `3` | `BLOCKER`: 要対応の未解決 `review-threads` あり |
| `4` | `BLOCKER`: `failing-checks`（`ci-failing` または `ci-github-rejected`） |
| `5` | `TIMEOUT`: `--watch` で共有デッドライン到達（待機中または一時エラー継続中） |
| `6` | `BLOCKER`: `merge-gate`（`closed-without-merge` / `draft-pr` / `changes-requested` / `review-required` / `merge-blocked` / `bot-thread-handoff`） |
| `7` | `BLOCKER`: `status-query`（恒久エラー即終了、一時エラー連続上限超過、`--once` の取得失敗） |
| `64` | CLI 引数不正（`EX_USAGE`） |

## 5. ポーリング・タイムアウト・リトライ契約

- **単調時計と共有デッドライン**: 経過時間計測は `performance.now()` を使い、`--timeout > 0` 時は開始時刻から算出した単一の `deadlineMs` をサブプロセス実行と待機スリープで共有する。
- **32-bit `setTimeout` 分割**: スリープ時間が `2_147_483_647` ms を超える場合、32-bit 符号付き整数上限ごとに分割待機して即発火（busy-spin）を防ぐ。
- **一時エラーと恒久エラー**:
  - `ENOENT` / `EACCES`、不正 PR URL、認証失敗（401 / 未ログイン）、存在しない PR / リポジトリ（404）、レート制限以外の 403、不正リポジトリ指定は恒久エラー（`retryable: false`）とし即座に終了コード `7` で終了する。
  - レート制限（403/429 含む）・ネットワーク・5xx・タイムアウト・JSON パース/スキーマ異常は一時エラー（`retryable: true`）とする。
  - `--once` では一時エラーでもリトライせず即座に終了コード `7` で終了する。
  - `--watch` では再試行する一時エラー時に `RETRY` を出力し、`min(max(interval, 60) * 2^(failures - 1), 300)` 秒（残りデッドラインで上限切り詰め）の指数バックオフで再試行する。連続失敗が `--max-query-errors` に達した回は `RETRY` を出さず終了コード `7` の終端 `BLOCKER` のみを返し、その前にデッドラインへ達すれば終了コード `5`（`status-unavailable`）を返す。成功したら連続失敗カウンタを `0` に戻す。

## 6. JSON / NDJSON 出力スキーマ

既定（`--pretty` なし）は 1 イベント 1 行のコンパクト JSON（`schemaVersion: 1`）を標準出力へ出力する。`--watch` では進捗イベント（`terminal: false`）が 0 行以上出力され、最後に必ず 1 行の終端イベント（`terminal: true`, `exitCode` 付き）が出力される。

共通エンベロープは次の通りです。

```json
{
  "schemaVersion": 1,
  "sequence": 1,
  "observedAt": "2026-12-08T00:00:00.000Z",
  "mode": "once | watch",
  "kind": "SNAPSHOT | READY | MERGED | BLOCKER | TIMEOUT | WAITING | RETRY",
  "terminal": true,
  "exitCode": 0
}
```

- `SNAPSHOT`（`mode: "once"`, `exitCode: 0`）: `snapshot`（`PrSnapshot`）と `decision`（`PrDecision`）を含む。
- `READY`（`mode: "watch"` / `exitCode: 0`）: `pr`（`ReadyPr`：`proof` / `headRefOid` / `awaitingResolutionThreads` / `reviewCount` / `issueCommentCount` を含む）。
- `MERGED`（`mode: "watch"`, `exitCode: 0`）: `pr`（`MergedPr`：`context`, `mergedAt`, `headRefOid`）。
- `BLOCKER`（`exitCode: 2 | 3 | 4 | 6 | 7`）: `blocker` 判別共用体。
- `TIMEOUT`（`mode: "watch"`, `exitCode: 5`）: `reason`（`WaitingReason | { kind: "status-unavailable", failure }`）。
- `WAITING`（`terminal: false`）: `pr`, `reason`。
- `RETRY`（`terminal: false`）: `failure`, `consecutiveFailures`, `retryInSeconds`。

## 7. 型レベル不変条件

`tests/1natsu-pr-steward/types.compile.ts` で `@ts-expect-error` により次の不正状態がコンパイル不能であることを検証する。

- `PrNumber` への素の `number` 代入
- `BLOCKED` + `FAILURE` / `ERROR` の `GitHubMergeAllowed` 扱い
- `GitHubMergeRefusal` または `headRollupState: "PENDING"` を含む `CiClean`
- `UNKNOWN` / `BEHIND` / `BLOCKED` / `CONFLICTING` / `DIRTY` や `REVIEW_REQUIRED` / `CHANGES_REQUESTED` を含む `ReadyPr`
- `proof` を欠く `ReadyPr`、および非 `0` の `exitCode` を持つ `READY` 判定
