# `watch-pr` の仕組みと使い方

`watch-pr` は、[1natsu-pr-steward](../../skills/1natsu-pr-steward/SKILL.md) に同梱されたゼロ依存の PR 監視 CLI（`skills/1natsu-pr-steward/scripts/watch-pr/watch-pr.mts`）です。エージェントが手動で繰り返し `gh` コマンドを実行してトークンを消費する代わりに、単一 PR の状態を最小の API 呼び出しで集約し、機械可読な判定（JSON / NDJSON と終了コード）を返します。

型契約・境界パーサー・エラー分類などの厳密な内部仕様は [spec.md](../../skills/1natsu-pr-steward/scripts/watch-pr/spec.md) を参照してください。運用全体の流れは [pr-steward.md](./pr-steward.md) にまとめています。

## 基本的な使い方

Node.js（22.18+）と Bun のどちらでも追加インストールなしで実行できます。

```bash
# 現在ブランチの PR を 1 回だけ検査して JSON を取得
node skills/1natsu-pr-steward/scripts/watch-pr/watch-pr.mts --once

# PR 番号と人間向け表示を指定して確認
bun skills/1natsu-pr-steward/scripts/watch-pr/watch-pr.mts --once --pr 76 --pretty

# マージ準備完了・ブロッカー検出まで監視（既定は --watch / --timeout 0）
node skills/1natsu-pr-steward/scripts/watch-pr/watch-pr.mts --watch --pr 76

# 別リポジトリの PR を監視（-R / --repo 指定時は --pr が必須）
node skills/1natsu-pr-steward/scripts/watch-pr/watch-pr.mts --watch -R owner/repo --pr 123

# Draft PR を意図的に監視（--allow-draft なしでは即座に終了コード 6 で停止）
node skills/1natsu-pr-steward/scripts/watch-pr/watch-pr.mts --watch --pr 76 --allow-draft
```

## データの取得経路（最小 3 呼び出し）

`watch-pr` は 1 回のポーリングを原則 3 種類の `gh` 呼び出しに絞っています（スレッドやチェックが 100 件を超える場合のみページネーションで追加取得）。他人の PR で非 author の人間が未解決 Bot スレッドへ返信している場合のみ、実行中の `gh` ユーザーを確認するため `gh api user` をプロセス内で最大 1 回だけ遅延取得します。すでに `MERGED` または `CLOSED` になっている PR では 1 回目の取得だけで短絡終了します。

```mermaid
flowchart LR
  Start(["開始"]) --> View["1. gh pr view<br/>PR 基本事実 + URL から<br/>host/owner/repo/number を抽出"]
  View -->|MERGED / CLOSED| Short["2・3 を省略して即判定"]
  View -->|OPEN| Threads["2. GraphQL REVIEW_THREADS_QUERY<br/>未解決スレッド + review/comment 総数"]
  View -->|OPEN| Rollup["3. GraphQL CHECK_ROLLUP_QUERY<br/>headRefOid ピン留めで<br/>Rollup 状態 + 全チェック取得"]
  Threads --> Classify["状態機械で判定<br/>(classifyPr)"]
  Rollup --> Classify
  Short --> Classify
```

2 回目以降のポーリングでは 1 回目に URL から解決したリポジトリ・PR 番号へ固定されるため、監視中にローカルの作業ブランチを切り替えても別 PR へ乗り移りません。

## 判定の優先順位と状態遷移

`watch-pr` は取得したスナップショットを常に次の優先順位で評価します。上位のブロッカー（衝突や未解決スレッド）が残っている間は、下位の待機やマージゲートより先にブロッカーとして停止します。

```mermaid
flowchart TD
  Snap(["スナップショット取得"]) --> Merged{"MERGED?"}
  Merged -->|Yes| Exit0M["exit 0: MERGED"]
  Merged -->|No| Closed{"CLOSED?"}
  Closed -->|Yes| Exit6C["exit 6: BLOCKER<br/>closed-without-merge (即短絡)"]
  Closed -->|No| Conflict{"CONFLICTING / DIRTY<br/>または BEHIND?"}
  Conflict -->|Yes| Exit2["exit 2: BLOCKER<br/>merge-conflicts / behind-base"]
  Conflict -->|No| Thread{"要対応の未解決スレッドあり?<br/>(返信済み Bot スレッドは除外)"}
  Thread -->|Yes| Exit3["exit 3: BLOCKER<br/>review-threads"]
  Thread -->|No| CiFail{"CI 失敗 または<br/>BLOCKED x ERROR/FAILURE?"}
  CiFail -->|Yes| Exit4["exit 4: BLOCKER<br/>failing-checks"]
  CiFail -->|No| ImmGate{"CHANGES_REQUESTED または<br/>allow-draft なしの Draft?"}
  ImmGate -->|Yes| Exit6A["exit 6: BLOCKER<br/>merge-gate (即停止)"]
  ImmGate -->|No| Wait{"CI pending または<br/>mergeable/status が UNKNOWN?"}
  Wait -->|Yes| Poll["WAITING 出力 → 待機して再取得<br/>(期限超過なら exit 5: TIMEOUT)"]
  Poll --> Snap
  Wait -->|No| PostGate{"REVIEW_REQUIRED /<br/>BLOCKED / handoff?"}
  PostGate -->|Yes| Exit6B["exit 6: BLOCKER<br/>merge-gate (チェック完了後)"]
  PostGate -->|No| Exit0R["exit 0: READY<br/>(ReadyPr 証明付き)"]
```

### 押さえておきたい 4 つの挙動

- **Draft PR は CI を待たずに即停止**: `--allow-draft` を付けずに Draft PR を `--watch` すると、CI が実行中でも待たずに終了コード `6`（`draft-pr`）で止まる。意図的に Draft を見守るときだけ `--allow-draft` を付ける。
- **計算中（`UNKNOWN`）で `READY` を誤報しない**: push 直後などで GitHub 側の `mergeable` や `mergeStateStatus` が `UNKNOWN` の間は、チェックが 0 件でも `READY` にせず `WAITING` として再取得する。
- **Bot スレッドの無限ループ防止**: AI レビュー Bot が開始した未解決スレッドに PR 作成者または取得可能な実行ユーザーが最終返信済みで再反論がない場合、`awaitingResolution: true` として要対応（`--watch` 時は終了コード `3`）の対象から外す。一方、第三者の返信時や実行ユーザー未特定時は `humanHoldReason` を付け、チェック完了後の `merge-gate` として扱う（`bot-thread-handoff` として `--watch` 時は終了コード `6`、`--once` 時は `0` で `SNAPSHOT` 内の判定へ）。
- **CI 0 件やレート制限への配慮**: ワークフローが存在しないリポジトリ（`statusCheckRollup === null`）はエラーではなく正常（`ci-clean`）として扱う。`NEUTRAL` や `SKIPPED` のチェックは `name` と `title` をそのまま返し、レート制限かどうかの解釈は呼び出し元のモデルへ委ねる。

## `--once` と `--watch` の出力・エラー時の動き

既定では 1 イベント 1 行のコンパクト JSON（`--watch` では NDJSON ストリーム）を標準出力へ出します。`--pretty` を付けると表や要約テキストに切り替わりますが、構造化詳細を省いた人間表示専用のためエージェント実行では使いません。

- **`--once`**: 1 回だけ取得して `SNAPSHOT`（生データ `snapshot` と分類結果 `decision`）を出し、成功なら常に終了コード `0`、取得失敗ならリトライせず即座に終了コード `7` で終わる。
- **`--watch`**: 待機中は `WAITING`、一時エラー時は `RETRY` を逐次出力し、最後に必ず終端イベント（`READY` / `MERGED` / `BLOCKER` / `TIMEOUT`）を 1 行出力して対応する終了コードで終わる。
  - **恒久エラー**（認証切れ 401、PR 不在 404、`gh` 未導入など）は無駄に待たず即座に終了コード `7` で停止する。
  - **一時エラー**（レート制限・5xx・ネットワーク切断・タイムアウト）は指数バックオフ（下限 60 秒・上限 300 秒）で再試行する。連続失敗上限（既定 5 回）に達すると終了コード `7`、共有デッドライン（`--timeout`）に達すると終了コード `5` で停止する。

## 終了コード早見表

| 終了コード | 終端イベント | 意味 |
|---|---|---|
| `0` | `SNAPSHOT` / `READY` / `MERGED` | `--help`、`--once` 成功、`--watch` でマージ準備完了またはマージ済み |
| `2` | `BLOCKER` | コンフリクト（`merge-conflicts`）またはベース遅れ（`behind-base`） |
| `3` | `BLOCKER` | 要対応の未解決インラインスレッドあり（`review-threads`） |
| `4` | `BLOCKER` | CI 失敗（`ci-failing` または GitHub 側の `ci-github-rejected`） |
| `5` | `TIMEOUT` | `--timeout` 超過（待機中または一時エラー継続中） |
| `6` | `BLOCKER` | マージゲート停止（`closed-without-merge` / `draft-pr` / `changes-requested` / `review-required` / `merge-blocked` / `bot-thread-handoff`） |
| `7` | `BLOCKER` | GitHub 取得・コンテキスト解決失敗（`status-query`） |
| `64` | なし（stderr のみ） | CLI 引数不正（`--repo` の `--pr` なし指定、`--once --watch` 併用など） |
