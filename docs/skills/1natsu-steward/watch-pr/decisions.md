# watch-pr v3 の設計判断

[設計の入口](./README.md) · [検証記録](./verification.md) · [呼び出し回数](./api-requests.md)

## 集約値だけで行動を決められなかった理由

[v2](https://github.com/1natsu-vacation/agent-skills/pull/84) は、適格性・Git・チェック・コメント・承認を独立に観測した。チェックの中でも `all`、`failed`、`pending`、`skipped` を保持していた。しかし、ポリシーは内訳から選んだ単一の `checks.status` を使って行動を決めていた。

[#98 の実測 JSON](https://github.com/1natsu-vacation/agent-skills/issues/98) を v2 の判定に沿って追うと、API の取得中に何も変化しなくても再現する。

1. [アダプタ](https://github.com/1natsu-vacation/agent-skills/blob/95d3b5a/skills/1natsu-pr-steward/scripts/watch-pr/adapters/github.mts#L657-L690) が、完了したスキャンの `CANCELLED` を「その他の失敗」に分類した。実行中の CodeRabbit は `pending` に残った。
2. [集約処理](https://github.com/1natsu-vacation/agent-skills/blob/95d3b5a/skills/1natsu-pr-steward/scripts/watch-pr/policy.mts#L44-L63) が、失敗を進行中より優先して `failing` を選んだ。
3. [判定処理](https://github.com/1natsu-vacation/agent-skills/blob/95d3b5a/skills/1natsu-pr-steward/scripts/watch-pr/policy.mts#L318-L334) が待機判定より先に `ACTION_REQUIRED` を返した。

v2 の「その他」の規定で動作は決まっていた。一方、手動停止を修正対象とする根拠や、並行するレビューをどこまで待つかは明示されていなかった。安全のため成功扱いを避ける判断と、コード修正を開始する判断には、それぞれ別の根拠が要る。

### 検討した代替案

| 案                                               | 採らなかった理由                                                                                                                                                                                                                                         |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| アダプタでキャンセルだけを失敗一覧から外す       | GitHub の集約が `FAILURE` のままなら、v2 は集約から再び `failing` を選ぶ。                                                                                                                                                                               |
| 進行中があれば常に待つ                           | 必須テストの失敗や対応すべきレビュー指摘まで、最も遅いジョブに待たされる。                                                                                                                                                                               |
| `checks.status` に `cancelled` を足す            | 同時に残る必須失敗、キャンセル、進行中の優先順位を一語に押し込む問題が残る。                                                                                                                                                                             |
| `BLOCKED` と集約失敗からチェックの拒否を推測する | 承認不足と非必須スキャンの失敗でも同じ組み合わせになる。v2 の [`rejected` の生成条件](https://github.com/1natsu-vacation/agent-skills/blob/95d3b5a/skills/1natsu-pr-steward/scripts/watch-pr/adapters/github.mts#L746-L770) では因果関係を特定できない。 |

v3 では個別の結果と必須性を保持する。失敗した必須チェックには先に対応する。キャンセルだけではコードの欠陥を特定できないため、他のチェックが終わってから必須なら人に判断を委ねる。非必須の異常も報告に残す。未知の結果や必須性を確認できない異常は人手判断に回す。

## GitHub の評価元と監視範囲

GitHub の [必須チェックの評価ルール](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks#conflicts-between-head-commit-and-test-merge-commit) に合わせ、テストマージにチェックがある場合はそちらを必須判定に使う。一方、HEAD にだけ付くレビュー Bot も監視する。テストマージが先に成功しても、HEAD のレビューが進行中なら監視を続ける。

- `CheckRun` と `StatusContext` の双方で `isRequired(pullRequestNumber: ...)` を問い合わせる。管理 API の権限やチェック名だけの照合に依存せず、対象 PR に対する回答を得る。
- GitHub が返した必須性は `reportedRequired` に保存し、評価元を考慮した必須性を `requirement` としてポリシーに渡す。同名でも別 ID の実行は残す。取得元をまたいで同一 ID が現れたときだけ評価元を優先する。
- OID ごとの生の集約状態は `sources` に保存する。個別の進行中に加え、どちらかの集約だけが進行中でも待機する。集約失敗だけで必須チェックの失敗を作り出さない。

この変換は GitHub アダプタの責務とした。別のプロバイダを追加するときは、そのサービスの評価対象、実行の識別方法、必須性を確認できる範囲を明らかにする。共通ポリシーは正規化後の結果と必須性を使い、GitHub の列挙値やブランチルールを解釈しない。

## 安定した観測が成立した時点での fail-fast

他のジョブがまだ動いていても、適格性と Git の計算状態を確認し、必須失敗などの対応理由が確定すれば返す。ここでいう安定とは、終端判定に使う情報が再確認でも一致することを指す。チェックがすべて完了する必要はない。

[必須失敗の実機検証](./verification.md) では、最初の取得中に別ジョブがキューから実行中へ移った。最初の `--once` は `snapshot:changing` で保留し、次の観測では他の 2 件が進行中のまま失敗を返した。この違いは、同じ HEAD で再実行が始まった直後や、取得中に新しい指摘が届いたときにも重要になる。

- **ページ間の変化**。v2 も 100 件ずつ全ページを読んでいた。v3 はページごとの集約と件数を照合し、変化した一覧を確定に使わない。件数不足や重複 ID による取得失敗と、取得できた値同士の矛盾も区別する。
- **終端直前の変化**。チェック、レビュースレッド、PR 情報を再確認する。ブランチ名が同じでもベースの先端が進むため、`baseRefOid`、`headRefOid`、`potentialMergeCommit` を比較に含める。
- **限界**。GitHub の複数の応答を原子的に読める保証はない。再確認の後で初めて登録されるジョブも予測できない。固定秒数の待機はこの問題を解消せず、安定した PR にも遅延を加えるため導入しなかった。

再確認には追加の API 呼び出しが必要になる。無関係なジョブの状態変化でも確定が次のポーリングに延び得る。更新が続く間の終了時刻は保証できないため、時間に上限がある利用者は `--timeout` を指定する。

## 要対応の指摘をインラインスレッドに限定する理由

リポジトリごとに、自動対応したい重要度の指摘をインラインに投稿するようレビュー Bot を設定する。`watch-pr` は未解決のインラインスレッドを対象とし、返信状況から要対応と解決待ちを分ける。

レビュー本文の補足や PR の会話欄には、軽微な提案、プレビューの URL、Bot の案内なども混在する。毎回すべての本文を取得して分類すると、ページ取得の回数や Steward に渡す JSON の量が増える。そこで、レビューと PR コメントは件数だけを取得し、終端候補の再確認で変化を検出する。本文だけにある指摘は自動対応の対象に含めない。

## 観測結果を誰が使うか

他人の PR や実行ユーザーを特定できない PR でも、状況の把握には全トラックが役立つ。そこで読み取りは続け、適格性の判定で Steward の自律編集を止める。

`terminal` はその呼び出しが終わることを表す。`READY` は監視上の待機・対応・人手判断の理由が残っていないことを表す。例えば `--allow-draft` で監視が `READY` でも `git.mergeGate` は `blocked` になる。逆に Git が `allowed` でも、非必須の失敗やキャンセルが残る場合、Ship は自動マージを有効化しない。

## 旧版 gh の互換処理を置く場所

`gh pr view --json` が受理するフィールドは CLI のバージョンに依存する。`baseRefOid` は [v2.62.0 の一覧](https://github.com/cli/cli/blob/v2.62.0/api/query_builder.go#L287) にはなく、[上流 PR #9938](https://github.com/cli/cli/pull/9938) で追加され、[v2.63.0](https://github.com/cli/cli/blob/v2.63.0/api/query_builder.go#L287-L289) で利用できる。`potentialMergeCommit` は両版に存在する。

通常は `gh pr view` で必要な PR 情報を一度に得る。事前のバージョン照会や予備の GraphQL 呼び出しは行わない。未対応フィールドのエラーだけを検出し、同じアダプタでは以後 `PrFacts` クエリを使う。既知の PR では URL の再解決も省ける。チェックとレビューの GraphQL 取得は両経路で共通して使う。

互換性を廃止する場合、対象はアダプタの `PR_FACTS_QUERY`、`useGraphqlFacts`、`pullRequest` 内の切り替えと専用テスト、利用条件の記載に限られる。共通のエラー分類と、チェック・レビュー用クエリは引き続き必要になる。フォールバックの分だけ PR フィールドの選択を二重に保守するため、追加時は両方の取得経路で同じ `PullRequestFacts` を得られるか確認する。
