# GitHub で watch-pr を実測するときのメモ

[設計の入口](./README.md) · [実測結果](./verification.md)

## 検証 PR を作る前に

1. 監視する CLI のコミットと `gh --version` を記録する。検証専用のベースと HEAD を作り、両方の初期 SHA を控える。管理者と必須化の対象、変更前の設定、解除担当を決めておく。
2. HEAD への push にだけ反応する独立したワークフローを 2 本用意する。片方は短時間で失敗または手動停止でき、再実行時は成功するジョブにする。もう片方は待機ジョブと実際の `preflight` を動かす。両方に制限時間を設け、片方の停止で他方が止まらないようにする。
3. 検証用 YAML も `bun fmt --check` の対象になる。事前に整形しておく。CodeRabbit のレビュー枠を使わない場合は、[PR 作成時から本文に `@coderabbitai ignore` を入れる](https://docs.coderabbit.ai/pr-reviews/when-reviews-run)。初回と追加 push 後に `SKIPPED` を確認する。

## 混在状態を取り逃さない

`--once` で内訳を保存し、`--watch` で推移を記録する。検証用の間隔は待機ジョブの長さに合わせる。既定の 120 秒より短いジョブは次回の観測までに終わることがある。

```bash
watcher=skills/1natsu-pr-steward/scripts/watch-pr/watch-pr.mts
# repo と pr に検証対象を設定し、ケースごとに出力先を分ける
out=$(mktemp -d)
node "$watcher" --pr "$pr" -R "$repo" --once > "$out/once.json" || echo "once exit $?"
node "$watcher" --pr "$pr" -R "$repo" --watch --interval 15 --timeout 360 > "$out/watch.ndjson" || echo "watch exit $?"
```

- **対象を固定する**。停止前に run ID、ワークフロー名、ブランチ、HEAD を照合する。停止要求後は結果が `CANCELLED` になるまで待つ。監視中の `WAITING` は内訳を持たず、同じ理由の出力は省略される。
- **必須性だけを変える**。非必須の結果を保存してから検証用ベースに対象ジョブだけを必須化する。設定後は同じ HEAD・同じチェック ID の `reportedRequired`、`requirement`、`sources[].evaluated` を確認する。`BLOCKED` だけでは原因を特定できない。
- **再実行と追加 push を分ける**。同じ SHA で再実行し、成功後に古いキャンセルが消えたかを確認する。別のケースで監視中に push し、終端の `pr.headRefOid` が新しい SHA かを確かめる。
- **取得中の更新も記録する**。`snapshot:changing` が出たら次の安定した観測も残す。必須失敗を返した時点で、他のジョブがまだ進行中だったかを見る。

## テストマージと後片付け

テストマージへのステータス登録は連携権限によって 403 になる。今回の検証では `refs/pull/<番号>/merge` を取得し、`potentialMergeCommit.oid`、両親の SHA、検証内容を照合した。その SHA を別の検証専用ブランチに push し、読み取り権限だけの CI を動かした。HEAD より長く走らせると、テストマージだけが進行中の状態を確認できる。

最後に run URL、試行番号、観測結果を保存し、検証 PR をマージせず閉じる。管理者に一時設定の復元を依頼し、ブランチに適用中のルールも確認する。Ruleset の削除禁止が残ると、必須チェックを外してもブランチを削除できない。検証用の参照だけを対象に、SHA が想定どおりで利用中の PR がないことを確認して片付ける。
