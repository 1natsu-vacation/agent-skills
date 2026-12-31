# `watch-pr` の仕組みと使い方

`watch-pr` は、[1natsu-pr-steward](../../skills/1natsu-pr-steward/SKILL.md) に同梱された単一 PR 監視用のスタンドアロン CLI（`skills/1natsu-pr-steward/scripts/watch-pr/watch-pr.mts`）です。エージェントや開発者が何度も `gh` コマンドを手打ちする代わりに、1 つの PR の状態を最小限の取得でまとめ、機械可読な JSON（監視中は NDJSON）と終了コードを返します。

スキル全体での運用フローは [pr-steward.md](./pr-steward.md)、開発者向けのデータ契約や内部仕様は [spec.md](../../skills/1natsu-pr-steward/scripts/watch-pr/spec.md) を参照してください。

## 基本的な使い方

Node.js（22.18+）または Bun があれば追加インストールなしで実行できます。

```bash
# 現在ブランチの PR を 1 回だけ検査して JSON を取得
node skills/1natsu-pr-steward/scripts/watch-pr/watch-pr.mts --once

# PR 番号と人間向けの出力表示を指定して確認
bun skills/1natsu-pr-steward/scripts/watch-pr/watch-pr.mts --once --pr 76 --pretty

# 監視完了または要対応・人手判断まで継続監視（既定は --watch）
node skills/1natsu-pr-steward/scripts/watch-pr/watch-pr.mts --watch --pr 76

# 別リポジトリの PR を監視（-R / --repo 指定時は --pr が必須）
node skills/1natsu-pr-steward/scripts/watch-pr/watch-pr.mts --watch -R owner/repo --pr 123

# Draft PR を明示的に許可して確認・監視
node skills/1natsu-pr-steward/scripts/watch-pr/watch-pr.mts --watch --pr 76 --allow-draft
```

主なオプションは次のとおりです（全一覧と厳密な制約は `--help` や仕様書を参照してください）。

- `--once` / `--watch`: 1 回だけ評価して終了するか、終端まで監視し続けるかを切り替える（省略時は `--watch`）。
- `--pr <number>` / `-R, --repo <[HOST/]OWNER/REPO>`: 対象 PR とリポジトリを指定する（`-R` 指定時は `--pr` 必須）。
- `--interval <seconds>` / `--timeout <seconds>`: 監視時のポーリング間隔（既定 `120` 秒）と全体の制限時間（既定 `0` = 無制限）。
- `--allow-draft`: `Draft PR` であることを停止理由にせず、チェックやコメントを評価・監視する。
- `--pretty`: JSON の代わりに人間が見やすい要約表を表示する（エージェント実行では省略する）。

## 監視中に出力が止まったとき

`--watch` は起動直後に PR を確認します。同じ PR で同じ待機理由が続く間は、最初の `WAITING` だけを表示し、出力せずに監視を続けます。待機理由が変わると再び `WAITING` が出ます。NDJSON と `--pretty` で共通の動作です。

一時エラー時は再試行のたびに `RETRY` が出ます。既定の待ち時間は順に 120 秒、240 秒、300 秒、300 秒です。復旧後も待機が必要なら、同じ理由でも `WAITING` が出ます。

`--timeout` は待機中も進みます。たとえば `--timeout 90` では、初回が `WAITING` なら既定の次回確認を待たずに `TIMEOUT` で終了します。短い期限内に再確認したい場合は `--interval 30` などを指定してください。

`TIMEOUT` は CLI の終端イベント（`terminal: true`、終了コード `5`）です。実行環境が終端イベントの出力前にプロセスを中断した場合は、[PR Steward の再実行と停止の条件](./pr-steward.md#実行環境のタイムアウトで監視が中断したとき)を参照してください。

## GitHub PR 画面と各トラックの対応

`watch-pr` は PR の状態を 1 つの曖昧な状態に潰さず、互いに独立した見方（トラック）へ分けて出力します。GitHub の PR 画面とは次のように対応します。

| `watch-pr` のトラック | GitHub PR 画面で対応する場所                             | 主な状態の意味                                                                               |
| --------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `Git`                 | マージボックスのコンフリクト・ベース遅れ・ルール保護表示 | `clean` / `conflicts` / `behind` / `computing` / `blocked`                                   |
| `Checks`              | Checks タブ・ステータスチェックの成否と進行状況          | `all` / `pending` / `failed` / `cancelled` / `skipped` / `unknown`                           |
| `Comments`            | Files changed 等の未解決インラインレビュースレッド       | `clear` / `actionable`（要対応あり）/ `awaiting-resolution`（PR 作成者が返信済みで解決待ち） |
| `Approvals`           | Reviewers 欄の承認ステータス                             | `approved` / `none` / `review-required` / `changes-requested`                                |

これに加えて `Open PR` / `Draft PR` では実行適格性（`Eligibility`：実行ユーザーと PR 作成者の一致・`Draft PR` かどうか）や `headRepo` を出力します。fork PR でも監視先は PR 側リポジトリのまま保持し、すでに `Merged PR` または `Closed PR` になっている場合は即座に終了判定を返します。

## 押さえておきたい動き

1. **対象適格性のチェック**: 他者作成 PR や `--allow-draft` なしの `Draft PR` は、`NEEDS_HUMAN` を返して自律編集を止める（各トラックの現状はそのまま同梱して出力する）。
2. **計算中の誤報防止**: プッシュ直後などで GitHub 側のマージ可否計算が終わっていない間は、チェックが 0 件でも `READY` にせず待機する。
3. **失敗の即時報告**: コンフリクト・ベース遅れ・要対応コメント・必須チェックの失敗が見つかれば、他のチェックが実行中でも待たずに `ACTION_REQUIRED` を返す。
4. **未解決 Bot スレッドの安全停止**: PR 作成者が返信済みの Bot スレッドは要対応から外し、チェック完了後も未解決なら `NEEDS_HUMAN` で終了する。このとき `SKIPPED` / `NEUTRAL` のチェック（Bot 以外を含む）が 1 件以上あれば `comments:unverified-bot-threads`、なければ `comments:awaiting-resolution` を返す。
5. **エラー時の振る舞い**: 認証切れや PR 不在などの恒久エラーは即座に終了コード `7` で止まり、ネットワークやレート制限などの一時エラーは `--watch` 中にバックオフで自動再試行する。

## v2 から v3 へ移行する

JSON の `schemaVersion` は `3` です。`checks.status` や `checks:rejected` で分岐している場合は、次の項目を使ってください。

**監視の終了**は `terminal` と `kind` で判断します。非必須の失敗・キャンセルや必須のキャンセルがあっても、別のチェックが進行中なら待ちます。必須の失敗や要対応コメントは先に返します。

**チェックの内訳**は `tracks.checks` の各一覧で確認します。`requirement` が `required` のキャンセルが残ると、監視完了後は `NEEDS_HUMAN` です。未知の結果や必須性が不明な異常も人手確認の対象です。

**マージ可否**は `tracks.git.mergeGate` で確認します。たとえば非必須のスキャンがキャンセルされ、Bot が成功すれば、他の条件を満たすと `READY` と `cancelled` の両方を返します。`--allow-draft` の Draft は監視完了後もマージできません。

## 終了コード早見表

`--once` と `--watch` のどちらでも同じ JSON 判定と終了コードを返します（`WAITING` は `--once` 終了時のみ終了コード `6`、監視中は進捗イベント）。

| 終了コード | 判定（`kind`）      | 意味                                                                                |
| ---------- | ------------------- | ----------------------------------------------------------------------------------- |
| `0`        | `READY` / `MERGED`  | 監視完了または `Merged PR`（`--help` 含む）                                         |
| `2`        | `ACTION_REQUIRED`   | コンフリクト、ベース遅れ、要対応インラインスレッド、必須チェックの失敗あり          |
| `3`        | `NEEDS_HUMAN`       | 他者 PR、`Draft PR`、解決待ち・未検証 Bot スレッド、承認待ち / 修正要求、保護ルール |
| `4`        | `CLOSED`            | 未マージの `Closed PR`                                                              |
| `5`        | `TIMEOUT`           | `--watch` で `--timeout` 超過                                                       |
| `6`        | `WAITING`           | `--once` 実行時点で Git 計算中またはチェック進行中                                  |
| `7`        | `ERROR`             | 恒久エラーまたは連続一時エラーの上限到達                                            |
| `64`       | なし（stderr のみ） | CLI 引数不正                                                                        |
