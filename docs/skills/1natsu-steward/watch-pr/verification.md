# watch-pr v3 の検証記録

[設計の入口](./README.md) · [実機検証のメモ](./e2e-notes.md) · [呼び出し回数](./api-requests.md)

[Issue #98](https://github.com/1natsu-vacation/agent-skills/issues/98) の発端は、[PR #97](https://github.com/1natsu-vacation/agent-skills/pull/97) でコード解析を手動停止した後、進行中のレビューを待たずに監視が終わったことだった。以下は [PR #102](https://github.com/1natsu-vacation/agent-skills/pull/102) の検証時点の記録。GitHub の現在の表示は再実行やルールの解除で変わり得る。

## 同じ実行の必須性だけを変える

[検証 PR #101](https://github.com/1natsu-vacation/agent-skills/pull/101) のベースを分離し、必須化の対象を `watch-pr-98-probe` だけに限定した。CLI は `97298ba` を使用した。次の表の先頭 2 行は同じ HEAD、同じチェック ID で、他のジョブも完了している。

| HEAD と実行                                                                                             | GitHub の観測                             | CLI の結果                                                |
| ------------------------------------------------------------------------------------------------------- | ----------------------------------------- | --------------------------------------------------------- |
| `4ef4cb3` [停止時](https://github.com/1natsu-vacation/agent-skills/actions/runs/52998208020/attempts/1) | 非必須、集約 `FAILURE`、Git は `UNSTABLE` | `READY`。キャンセル 1 件を報告                            |
| `4ef4cb3` 同じ実行を必須化                                                                              | 必須、集約 `FAILURE`、Git は `BLOCKED`    | `NEEDS_HUMAN`。理由は `checks:cancelled` と `git:blocked` |
| `4ef4cb3` [再実行](https://github.com/1natsu-vacation/agent-skills/actions/runs/52998208020/attempts/2) | 必須、集約 `SUCCESS`                      | `READY`。同名の実行は 1 件、キャンセルは 0 件             |

集約値が同じでも、必須性によって Steward が次に取る行動は変わる。非必須時の `READY` でも Ship はキャンセルが残る間、自動マージを有効化しない。

## 必須失敗と必須キャンセルを比較する

| 実行                                                                                                            | 他の 2 件が進行中                                                | その後                                                                                                                                                                                                                                              |
| --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0835d74` [必須失敗](https://github.com/1natsu-vacation/agent-skills/actions/runs/53034615114)                  | 安定した観測で `ACTION_REQUIRED`、`checks:failing`、終了コード 2 | [他のジョブ](https://github.com/1natsu-vacation/agent-skills/actions/runs/53034615119)の完了を待たずに終了                                                                                                                                          |
| `a8e2034` [必須キャンセル](https://github.com/1natsu-vacation/agent-skills/actions/runs/53034703955/attempts/1) | `WAITING`、`checks:pending`                                      | [他のジョブ](https://github.com/1natsu-vacation/agent-skills/actions/runs/53034703959)が成功すると `NEEDS_HUMAN`、終了コード 3。[同じ HEAD の再実行](https://github.com/1natsu-vacation/agent-skills/actions/runs/53034703955/attempts/2)で `READY` |

必須失敗の最初の `--once` は `snapshot:changing` を返した。別ジョブの状態が観測をまたいで `QUEUED` から `IN_PROGRESS` に変わっていた。続く `--watch` と `--once` はどちらも他の 2 件が進行中のまま必須失敗を報告した。初回で必ず終了するという前提は置けない。

## 取得元と並列数を変える

- **12 件のチェック**。[非必須の停止](https://github.com/1natsu-vacation/agent-skills/actions/runs/52995307224/attempts/1)と[並行ジョブ](https://github.com/1natsu-vacation/agent-skills/actions/runs/52995307292)を含む 12 件を観測した。進行中が 2 件ある間は待機し、完了後はキャンセルを保持したまま `READY` になった。CodeRabbit はスキップし、進行中のレビューを模した待機ジョブを使った。
- **監視中の push**。監視開始時の `d669a4c` から [`c73d1f4`](https://github.com/1natsu-vacation/agent-skills/actions/runs/52996136847) に更新した。終端イベントは新しい HEAD と非必須の失敗 2 件を報告した。うち 1 件は整形違反で、[整形後の preflight](https://github.com/1natsu-vacation/agent-skills/actions/runs/52996493303) は成功した。
- **同名の実行と異なる SHA**。HEAD `43f175d` が成功した時点で、[テストマージ `7e4f2a0` 上の同名ジョブ](https://github.com/1natsu-vacation/agent-skills/actions/runs/52997437187)は進行中だった。両方の実行を保持し、テストマージを評価元に選んで待機し、両方が成功してから `READY` になった。
- **旧版 gh**。gh 2.46.0 では `baseRefOid` 指定時に `Unknown JSON field` を再現した。互換処理の追加後、同じ CLI から #101 と #102 の両方で PR 情報を取得できた。通常経路は gh 2.108.0 で確認した。

## 公開 PR の読み取りとローカルテスト

[PyTorch #210818](https://github.com/pytorch/pytorch/pull/210818) の `0bf1f7a` では 349 件を 4 ページで取得した。以下は公開 PR のチェック結果をそのまま使い、所有者・ライフサイクル・コメントなどをローカルで固定した補足テストにあたる。各 PR 自体のマージ可否は評価していない。

| 取得元                                                                  | 観測した組み合わせ                    | ポリシーの判定    |
| ----------------------------------------------------------------------- | ------------------------------------- | ----------------- |
| [github/docs #47516](https://github.com/github/docs/pull/47516)         | 81 件中、必須キャンセル 38 件         | `NEEDS_HUMAN`     |
| [github/docs #47502](https://github.com/github/docs/pull/47502)         | 必須キャンセル 37 件と非必須失敗 1 件 | `NEEDS_HUMAN`     |
| [vercel/next.js #103926](https://github.com/vercel/next.js/pull/103926) | 必須キャンセル 2 件と必須失敗 3 件    | `ACTION_REQUIRED` |

[アダプタのテスト](../../../../tests/1natsu-pr-steward/github.test.ts)は模擬応答で 0、1、2、10、99、100、101、251、10,001 件を順方向と逆順で確認する。[判定のテスト](../../../../tests/1natsu-pr-steward/checks-v3.test.ts)と [CLI テスト](../../../../tests/1natsu-pr-steward/smoke.test.ts)も参照する。10,001 件は実際に GitHub Actions で同時実行した件数や GitHub の上限を表さない。
