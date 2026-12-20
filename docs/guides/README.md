# 利用者ガイド

このリポジトリのスキルは、細かい手順を指示するより「何を達成したいか」と「どう確かめれば終わりか」を伝えるときに力を発揮します。日常的なスキルは会話の文脈から自動で選ばれ、明示起動限定のスキルや狙いを定めて動かしたいスキルは呼び出して使います。

インストール方法は [README.md](../../README.md) をご覧ください。

## 基本的な使い方

### 目標と確認条件を自分の言葉で伝える

手元の作業を任せるときは、手順を細かく指定せず、達成したい状態と完了の判断条件を伝えます。

```text
feature/auth を main へ rebase したら衝突した。両方の意図を壊さず解消してテストを通し、完了まで進めて。
```

### 原因が見えない不具合は協調調査に切り替える

コードを読むだけでは原因を絞り込めない不具合では、推測で直させず、一緒に動かして切り分ける進め方を頼めます。

```text
このフォームの送信だけ本番ビルドで失敗する。二人三脚デバッグで原因を一緒に切り分けたい。
```

### スキル名を指定して呼び出す

進行中のやり方や計画を前提から問い直したいときや、明示起動限定のスキル（`1natsu-hunk` など）を使いたいときは、スキルを指定して呼び出します。

```text
/1natsu-rethink いま進めているエラーハンドリング案を前提から考え直して。
```

## 場面からスキルを選ぶ

| やりたいこと                                                                                              | 使うスキル                                                                           |
| --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 変更を論理単位で整理し、規約に沿ってコミットする                                                          | [1natsu-commit](../../skills/1natsu-commit/SKILL.md)                                 |
| ベースブランチを解決し、ローカル拡張・`PR.md`・現 `HEAD` の証跡を踏まえて GitHub PR を作成する            | [1natsu-create-pr](../../skills/1natsu-create-pr/SKILL.md)                           |
| PR に付いたレビュー指摘を確認し、修正や返信まで対応する                                                   | [1natsu-pr-review-handler](../../skills/1natsu-pr-review-handler/SKILL.md)           |
| 作成済みの PR（Draft 含む）を見守り、衝突解消・レビュー対応・CI 修正・マージ可否判断を行う                | [1natsu-pr-steward](../../skills/1natsu-pr-steward/SKILL.md)                         |
| コンフリクト解消から検証・`--continue` などの完了処理まで自律で進める                                     | [1natsu-auto-resolve-conflicts](../../skills/1natsu-auto-resolve-conflicts/SKILL.md) |
| 変更の経緯を確認しながら、1 ファイルずつ承認してコンフリクトを解消する                                    | [1natsu-pair-resolve-conflicts](../../skills/1natsu-pair-resolve-conflicts/SKILL.md) |
| 静的解析で絞れない不具合を、実行結果のやり取りで原因特定する                                              | [1natsu-pair-debug](../../skills/1natsu-pair-debug/SKILL.md)                         |
| 稼働中の Hunk セッションへ接続し、ローカル差分をレビューする（experimental・明示起動のみ）                | [1natsu-hunk](../../skills/1natsu-hunk/SKILL.md)                                     |
| 実装に合わせたドキュメント整備や、既存文書・永続メモリの監査を行う                                        | [1natsu-document-harness](../../skills/1natsu-document-harness/SKILL.md)             |
| 長くなったり読みにくくなったりした文書を、意図を保ったまま 0 から書き直す                                 | [1natsu-refactor-prose](../../skills/1natsu-refactor-prose/SKILL.md)                 |
| 成果物や設計案を前提から見直し、白紙の案と比べる                                                          | [1natsu-rethink](../../skills/1natsu-rethink/SKILL.md)                               |
| 変更後のテスト・実機確認・証跡収集を、現 `HEAD` の実測結果で裏取りする                                    | [1natsu-verify](../../skills/1natsu-verify/SKILL.md)                                 |
| PR 作成前の差分や修正コミットを、独立コンテキストの敵対的レビューで審査する                               | [1natsu-review](../../skills/1natsu-review/SKILL.md)                                 |
| リポジトリ固有の検証スキル（`.agents/skills/verify/` 等）を調査・生成し、実機証明まで行う（明示起動のみ） | [1natsu-create-verify](../../skills/1natsu-create-verify/SKILL.md)                   |
| 既存の検証スキルをソース照合とライブ実行で監査し、乖離やハーネス不備を保守する（明示起動のみ）            | [1natsu-maintain-verify](../../skills/1natsu-maintain-verify/SKILL.md)               |

## トピック別ガイド

- [PR 作成をリポジトリに合わせる（`PR.md` とローカル `create-pr` スキル）（create-pr.md）](./create-pr.md)
- [プロジェクト固有の検証スキルを作る・使う・保つ（verify.md）](./verify.md)
- [独立コンテキストでレビューする・`REVIEW.md` を育てる（review.md）](./review.md)
- [PR の見守りとマージ可否判断（pr-steward.md）](./pr-steward.md)
- [`watch-pr` の仕組みと使い方（watch-pr.md）](./watch-pr.md)
