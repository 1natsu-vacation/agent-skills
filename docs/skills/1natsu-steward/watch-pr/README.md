# watch-pr v3 の設計

`1natsu-pr-steward` に同梱する監視 CLI の保守者向け資料。利用者向けの操作は[使い方と移行手順](../../../guides/watch-pr.md)、入出力と判定順序は配布物の[仕様書](../../../../skills/1natsu-pr-steward/scripts/watch-pr/spec.md)を参照する。

## 何を分けたか

[Issue #98](https://github.com/1natsu-vacation/agent-skills/issues/98) では、停止したスキャンと進行中のレビューを同時に観測できていた。それでも最初のポーリングで自律修正の判定が出た。原因を追うには、次の問いを分ける必要がある。

| 問い                       | 判断材料                                                     | 判断する場所                                                                                 |
| -------------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| 何が起きたか               | 個々の結果、進行中の実行、集約状態、評価対象のコミット       | [GitHub アダプタ](../../../../skills/1natsu-pr-steward/scripts/watch-pr/adapters/github.mts) |
| 今、監視を続けるか         | 観測の安定性、必須性、Git・レビュー・承認も含めた判定順序    | [共通ポリシー](../../../../skills/1natsu-pr-steward/scripts/watch-pr/policy.mts)             |
| 修正・再実行に進めるか     | `ACTION_REQUIRED` の理由、対象 HEAD、変更範囲と権限          | [PR Steward](../../../../skills/1natsu-pr-steward/SKILL.md)                                  |
| 自動マージを有効化できるか | 明示的な許可、最新 HEAD の検証、非必須を含むチェック結果など | [Ship](../../../../skills/1natsu-ship/SKILL.md)                                              |

## 読み分け

- [設計判断](./decisions.md) — v2 のどの前提が崩れたか。必須性、判定順序、再取得、旧版 gh への対応をどう決めたか。
- [検証記録](./verification.md) — 同じキャンセルを必須化した前後の差、並行実行、テストマージ、実証できた範囲。
- [実機検証のメモ](./e2e-notes.md) — 次回の準備、観測の取り方、見落としやすい条件と後片付け。
- [API 呼び出しの見積もり](./api-requests.md) — v2 との差、15・30・350 件での比較、レート制限を考えるときの注意点。

実行の成否や監視の進捗、PR の状態、次の行動を出力でどう分けるかは [Issue #103](https://github.com/1natsu-vacation/agent-skills/issues/103) で検討する。v3 の利用者は現行の `kind`、`terminal`、`reasons`、`tracks` を参照する。
