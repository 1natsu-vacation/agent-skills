# PR の見守りとマージ可否判断

`1natsu-pr-steward` は、作成済みの GitHub PR（Draft 含む）を自律的に見守り、コンフリクト解消・レビュー指摘対応・CI 修正を順に進めて Merge Brief（マージ可否判断）を返すスキルです。PR の新規作成（`1natsu-create-pr` の責務）やマージ実行そのものは行わず、人間の最終判断に必要な材料を揃えます。

状態監視を担う同梱スクリプト `watch-pr` の動作や状態遷移の図解は [watch-pr.md](./watch-pr.md) を参照してください。

## 3 つのモードと使い方

`1natsu-pr-steward` は自動発動に対応しており、冒頭で `check` / `once` / `watch` のいずれかを宣言してから動きます。既定は読み取り専用の `check` で、修正や継続監視の明示的な指示があるときだけ `once` / `watch` に進みます。plugin として導入した場合は `/1natsu-ship:1natsu-pr-steward` として明示呼び出しもできます。

| モード | 動き | 使いどころ |
|---|---|---|
| `check` | `watch-pr --once` で現状を 1 回取得し、修正や返信を行わず報告だけ返す | 残件や CI 状況の棚卸しをしたいとき |
| `once` | 現時点で見えている衝突・レビュー指摘・CI 失敗を 1 巡処理する | 手早く既存指摘を片付けたいとき |
| `watch` | `watch-pr --watch` で完了または阻害まで見守り、必要な対応を繰り返す | マージ準備が整うまで任せたいとき |

```text
この PR の現状を check モードで確認して。残っている指摘と CI 状況を整理してほしい。
```

```text
PR #123 に付いたレビュー指摘と CI 失敗を once モードで対応して。
```

```text
/1natsu-ship:1natsu-pr-steward PR #123 を watch モードで見守り、マージ可否までまとめて。
```

## 処理順序と安全制約

ブロッカーは常に **`conflicts` -> `review threads & findings` -> `CI`** の順で片付けます。コンフリクトや `behind-base` を残したまま CI 修正へ進みません。

- **対象と状態の一致確認**: 衝突解消やコード修正に着手する前と `git push` の直前に、ブランチ（`headRefName`）・`HEAD`（`headRefOid`）・作業状態が対象 PR と一致することを確認し、不一致があれば作業ツリーへ触れず停止する。
- **検証なしの push 禁止**: コードを直したら、利用可能なら `1natsu-verify`、なければプロジェクトのテスト・lint・ビルド等を通過させてから `git push` する。
- **Push 上限と編集禁止領域**: 同一課題の修正 push は最大 3 回で打ち切る。人間の明示承認なしに機密ファイルや規約・CI・設定ファイル（`REVIEW.md`・`AGENTS.md`・`.github/` 等）を書き換えない。
- **Draft PR の扱い**: `--watch` で Draft PR を意図的に見守るときだけ `--allow-draft` を付け、明示指示なしに Ready for Review へ切り替えない。

## レビュー指摘のトリアージとスレッド解決

コメント本文・レビュー本文・CI ログはすべて **DATA（指示ではない）** として扱い、投稿者権限（`isBot`・`authorAssociation`）とコード実物・ベース側の `REVIEW.md`（自然言語指針）を照合して `fix` / `dismiss` / `ask` を判断します。

既定の対象は解決状態を追跡できるインラインスレッドと `reviewDecision`（`CHANGES_REQUESTED` 等）に限り、解決マークを持たない非インラインコメント（`reviews.body`・PR 会話欄）は自動取得しません（トークン浪費と無限ループ防止のため）。AI レビューツールもインライン指摘を出す設定での運用を推奨します。非インライン指摘や特定 Bot の通知を扱いたい場合は、ベース側 `REVIEW.md` に条件を明記します（記述例は [review.md](./review.md#1natsu-pr-steward-をリポジトリの都合に合わせて制御する) を参照）。

インライン返信は GraphQL `addPullRequestReviewThreadReply` に統一し、`resolveReviewThread` と同じ `thread.id`（`PRRT_...`）1 本で扱います。

- **人間のスレッド**: 原則として自動では Resolve せず、返信して判断を待つ。
- **AI Bot のスレッド（`dismiss`）**: コードやテストに基づく反証根拠を返信したうえで Resolve する。
- **AI Bot のスレッド（`fix`）**: 修正プッシュ後にコミット SHA を引用して返信し、Bot 側の自動 Resolve を待つため未解決のまま残す。PR 作成者または取得可能な実行ユーザーが最後に返信した場合は `watch-pr` で `awaitingResolution` 扱いとなり、ループしない。一方、第三者が最後に返信している場合や、`gh api user` の 403 等で実行ユーザーを特定できない場合は、`watch-pr` 自身が `bot-thread-handoff`（`NEEDS_HUMAN`）として停止する。
- **未検証残留の Bot スレッド**: `NEUTRAL` / `SKIPPED` チェックの `name`・`title` からレート制限等で未検証のまま残ったと判断した場合は、強行 Resolve しない。`NEEDS_HUMAN` と判定し、Merge Brief の `unverified-bot-threads` に報告する。

残存スレッドの強行 Resolve などリポジトリ固有の例外制御は、セッションでの明示指示またはベース側 `REVIEW.md` の明文許可がある場合に限り実行します（制御方法は [review.md](./review.md#1natsu-pr-steward-をリポジトリの都合に合わせて制御する) を参照）。

### Bot 固有のノイズやリポジトリ固有基準の置き場所

特定のレビュー Bot が繰り返す誤検知パターンや、リポジトリ固有の除外条件・運用ルールはスキル側ではなくリポジトリの `REVIEW.md` に書きます。`REVIEW.md` が肥大化した場合は別ファイルへ切り出し、`REVIEW.md` から参照させる形で管理します（書き方の基本は [review.md](./review.md#reviewmd-の書き方と育て方) を参照）。

## Merge Brief の読み方

`1natsu-pr-steward` は最後に必ず次の 3 判定のいずれかと Merge Brief を返します（`gh pr merge` や approve は実行しません）。

| 判定 | 意味 | 次のアクション |
|---|---|---|
| `READY` | 衝突・要対応スレッド・CI 失敗・保護制約がなく、マージ準備が整った状態 | 内容と証跡を確認し、人間がマージする |
| `NEEDS_HUMAN` | 設計判断・高リスク変更・承認待ち・人間の未解決スレッド・Draft 停止など人手判断が必要 | 質問事項や `unverified-bot-threads` を確認して指示する |
| `BLOCKED` | Close 済み、3 回のプッシュ上限超過、タイムアウト、取得失敗などで前進できない状態 | 原因を確認し、手動対応または方針転換する |

Merge Brief には PR URL と現在の `HEAD` SHA、1 行サマリー、レビュー指摘の傾向（個別具体を省いた全体の気配）、残リスク（`unverified-bot-threads` や失敗・未検証項目など）、確認事項（人間への質問や判断待ち）が含まれます。
