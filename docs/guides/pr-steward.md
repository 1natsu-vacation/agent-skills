# PR の見守りとマージ可否判断

`1natsu-pr-steward` は、Open 済みの GitHub PR を自律的に見守り、コンフリクト解消・レビュー指摘対応・CI 修正を順に進めて Merge Brief（マージ可否判断）を返すスキルです。PR の新規作成やマージ実行そのものは行わず、人間の最終判断に必要な材料を揃えます。

## 3 つのモードと使い方

`1natsu-pr-steward` は自動発動に対応しており、目的に応じて `check` / `once` / `watch` の 3 モードで動作します。plugin として導入した場合は `/1natsu-ship:1natsu-pr-steward` として明示呼び出しもできます。

| モード | 動き | 使いどころ |
|---|---|---|
| `check` | スナップショットを 1 回取得し、修正や返信を行わず現状だけ報告する | 残件や CI 状況の棚卸しをしたいとき |
| `once` | 現時点で見えている衝突・レビュー指摘・CI 失敗を 1 サイクルで処理する | 手早く既存指摘を片付けたいとき |
| `watch` | 補助スクリプトで完了・阻害まで見守り、必要な対応を繰り返す | マージ準備が整うまで任せたいとき |

```text
この PR の現状を check モードで確認して。残っている指摘と CI 状況を整理してほしい。
```

```text
PR #123 に付いたレビュー指摘と CI 失敗を once モードで対応して。
```

```text
/1natsu-ship:1natsu-pr-steward PR #123 を watch モードで見守り、マージ可否までまとめて。
```

## `watch-pr.ts` の仕組みと Draft PR

状態取得と待機にはゼロ依存の補助スクリプト `watch-pr.ts` を使います。`check` と `once` では `--once` で正規化済みスナップショットを 1 回取得し、`watch` では `--watch` でトークンを消費せずに状態変化を待機します。

- **Settle 猶予（`--settle`、既定 20 秒）**: プッシュ直後は GitHub の webhook チェックや AI レビュー Bot の登録が遅れるため、即座に `READY` とみなさず猶予時間後に再確認してから確定する。
- **Draft PR の扱い**: `--once` は Draft PR もそのまま調査できる。`--watch` で Draft PR を見守る場合は `--allow-draft` を指定する（未指定の Draft PR は `NEEDS_HUMAN` として停止し、指示なしに Ready へ変更しない）。

## スレッド解決（Plan β）とレート制限の扱い

修正コミットは返信より先に `git push` し、返信には必ずプッシュ済みコミットの SHA を添えます。スレッドの解決可否は投稿者とトリアージ結果で分けます。

- **人間のスレッド**: 原則として自動では Resolve せず、返信して判断を待つ。
- **AI Bot のスレッド（`dismiss`）**: コードやテストに基づく根拠を返信したうえで Resolve する。
- **AI Bot のスレッド（`fix`）**: 修正プッシュ後にコミット SHA を返信し、Bot 側の自動 Resolve を待つため未解決のまま残す。
- **レート制限・未検証 Bot**: チェックにレート制限（`NEUTRAL` かつ rate-limit 表示など）が検出された場合、残る Bot スレッドを強行 Resolve せず Merge Brief の `unverified-bot-threads` として報告する。

残存スレッドの強制 Resolve は、人間から「強行 Resolve して」などの明示指示がある場合、またはベースブランチ側の `REVIEW.md` で明示許可されている場合に限って実行します。

## Merge Brief の読み方

`1natsu-pr-steward` は最後に必ず次の 3 判定のいずれかと Merge Brief を返します（`gh pr merge` は実行しません）。

| 判定 | 意味 | 次のアクション |
|---|---|---|
| `READY` | 衝突・未解決ブロッカー・CI 失敗がなく、マージ準備が整った状態 | 内容と証跡を確認し、人間がマージする |
| `NEEDS_HUMAN` | 設計判断・高リスク変更・人間の未解決スレッド・Draft 停止など人手判断が必要 | 質問事項や `unverified-bot-threads` を確認して指示する |
| `BLOCKED` | Close 済み、3 回のプッシュ上限超過、外部要因などで前進できない状態 | 原因を確認し、手動対応または方針転換する |

Merge Brief には PR URL と現在の `HEAD` SHA、1 行サマリー、現 `HEAD` 上での検証生出力、残余リスク（`unverified-bot-threads` や人間への質問）、切り戻し（Undo）手順が含まれます。
