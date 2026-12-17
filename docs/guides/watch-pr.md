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

# マージ準備完了または要対応・人手判断まで継続監視（既定は --watch）
node skills/1natsu-pr-steward/scripts/watch-pr/watch-pr.mts --watch --pr 76

# 別リポジトリの PR を監視（-R / --repo 指定時は --pr が必須）
node skills/1natsu-pr-steward/scripts/watch-pr/watch-pr.mts --watch -R owner/repo --pr 123

# Draft PR を明示的に許可して確認・監視
node skills/1natsu-pr-steward/scripts/watch-pr/watch-pr.mts --watch --pr 76 --allow-draft
```

主なオプションは次のとおりです（全一覧は `--help` で確認できます）。

- `--once` / `--watch`: 1 回スナップショット取得か継続監視かを切り替える（同時指定不可、省略時は `--watch`）。
- `--pr <number>` / `-R, --repo <[HOST/]OWNER/REPO>`: 対象 PR とリポジトリを指定する（`-R` 指定時は `--pr` 必須）。
- `--interval <seconds>`: 監視時のポーリング間隔（既定 `60` 秒）。
- `--timeout <seconds>`: 全体の制限時間（既定 `0` = 無制限）。
- `--max-query-errors <count>`: 一時的な取得失敗が連続したときに終了する上限回数（既定 `5` 回、5 回目の失敗で終了し再試行は最大 4 回）。
- `--allow-draft`: `--once` と `--watch` の両方で Draft 状態を停止理由にしない。
- `--pretty`: JSON の代わりに人間が見やすい要約表を表示する（エージェント実行では省略する）。

## GitHub PR 画面と各トラックの対応

`watch-pr` は PR の状態を 1 つの曖昧な状態に潰さず、互いに独立した見方（トラック）へ分けて出力します。GitHub の PR 画面とは次のように対応します。

| `watch-pr` のトラック | GitHub PR 画面で対応する場所 | 主な状態の意味 |
|---|---|---|
| `Git` | マージボックスのコンフリクト・ベース遅れ・ルール保護表示 | `clean` / `conflicts` / `behind` / `computing` / `blocked` |
| `Checks` | Checks タブ・ステータスチェックの成否と進行状況 | `clean` / `pending` / `failing` / `rejected`（ブランチ保護等による拒否） |
| `Comments` | Files changed 等の未解決インラインレビュースレッド | `clear` / `actionable`（要対応あり）/ `awaiting-resolution`（PR 作成者が返信済みで解決待ち） |
| `Approvals` | Reviewers 欄の承認ステータス | `approved` / `none` / `review-required` / `changes-requested` |

これに加えてオープン PR では実行適格性（`Eligibility`：現在の CLI ユーザーと PR 作成者の一致、および Draft かどうか）を確認し、すでにマージ済みまたは未マージのまま閉じられている PR は即座に終了判定を返します。

## 押さえておきたい動き

1. **対象適格性のチェック**: 自分の PR でない場合や `--allow-draft` なしの Draft PR の場合、変更作業を止めさせるため `NEEDS_HUMAN` を返す（`--once` では現在の各トラック情報もそのまま同梱して返す）。
2. **計算中の誤報防止**: プッシュ直後などで GitHub 側のマージ可否計算がまだ終わっていない間は、チェックが 0 件でも `READY` にせず待機を続ける。
3. **失敗の即時報告**: コンフリクト・ベース遅れ・要対応コメント・チェック失敗が見つかった場合は、他に実行中のチェックが残っていても待たずに `ACTION_REQUIRED` で止まる。
4. **Bot スレッドのループ防止**: Bot が開始した未解決スレッドへ PR 作成者がすでに返信している場合、要対応（`ACTION_REQUIRED`）から外し、チェック完了後に未解決のまま残っていれば `NEEDS_HUMAN` として人手へ引き継ぐ。
5. **エラー時の振る舞い**: 認証切れや PR 不在などの恒久エラーは待たずに終了コード `7` で停止する。ネットワークやレート制限などの一時エラーは `--watch` 中に指数バックオフ（最短 60 秒〜最長 300 秒）で自動再試行する。

## 終了コード早見表

| 終了コード | 終端イベント | 意味 |
|---|---|---|
| `0` | `SNAPSHOT` / `READY` / `MERGED` | `--help`、`--once` 成功、`--watch` でマージ準備完了またはマージ済み |
| `2` | `ACTION_REQUIRED` | コンフリクト、ベース遅れ、要対応インラインスレッド、チェック失敗あり |
| `3` | `NEEDS_HUMAN` | 他者 PR、Draft、解決待ちスレッド、承認待ち / 修正要求、保護ルールによるブロック |
| `4` | `CLOSED` | 未マージのまま Close 済み |
| `5` | `TIMEOUT` | `--timeout` 超過（待機中または一時エラー継続中） |
| `7` | `ERROR` | `--once` の取得失敗、`--watch` の恒久エラー、または連続一時エラー上限到達 |
| `64` | なし（stderr のみ） | CLI 引数不正（`--repo` の `--pr` なし指定、`--once` と `--watch` の併用など） |
