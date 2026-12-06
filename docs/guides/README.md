# 利用者ガイド

このリポジトリのスキルは、細かい手順を指示するより「何を達成したいか」と「どう確かめれば終わりか」を伝えるときに力を発揮します。日常的なスキルは会話の文脈から自動で選ばれ、影響範囲の大きいスキルは明示的に呼び出して使います。

インストール方法は [README.md](../../README.md) をご覧ください。

## これだけ覚えておけば使える

手元の作業を任せるときは、達成したい状態と確認の条件を自分の言葉で伝えます。

```text
feature/auth を main へ rebase したら衝突した。両方の意図を壊さず解消してテストを通し、完了まで進めて。
```

静的解析だけでは原因が絞れない不具合では、推測させずに人間との協調調査へ切り替えます。

```text
このフォームの送信だけ本番ビルドで失敗する。二人三脚デバッグで原因を一緒に切り分けたい。
```

今のやり方や計画そのものを前提から疑い直したいときは、スキルを明示して呼び出します。

```text
/1natsu-rethink いま進めているエラーハンドリング案を前提から考え直して。
```

## 場面からスキルを選ぶ

| やりたいこと | 使うスキル |
|---|---|
| 変更を論理単位で整理し、規約どおりにコミットする | [1natsu-commit](../../skills/1natsu-commit/SKILL.md) |
| ブランチに応じた PR を構造化された説明付きで作成する | [1natsu-create-pr](../../skills/1natsu-create-pr/SKILL.md) |
| Open 済み PR へのレビュー指摘を検証して対応する | [1natsu-pr-review-handler](../../skills/1natsu-pr-review-handler/SKILL.md) |
| コンフリクト解消から検証・`--continue` まで自律で完了させる | [1natsu-auto-resolve-conflicts](../../skills/1natsu-auto-resolve-conflicts/SKILL.md) |
| 履歴の解説を確認しながら 1 ファイルずつ承認して解消する | [1natsu-pair-resolve-conflicts](../../skills/1natsu-pair-resolve-conflicts/SKILL.md) |
| ランタイム依存の不具合を観測コードと報告の往復で特定する | [1natsu-pair-debug](../../skills/1natsu-pair-debug/SKILL.md) |
| 変更内容や既存ドキュメント・永続メモリを監査し、整備する | [1natsu-document-harness](../../skills/1natsu-document-harness/SKILL.md) |
| 肥大化したり読みにくくなったりした自然言語の文書を書き直す | [1natsu-refactor-prose](../../skills/1natsu-refactor-prose/SKILL.md) |
| 成果物や設計案を前提から見直し、白紙の案と比べる | [1natsu-rethink](../../skills/1natsu-rethink/SKILL.md) |
| ローカル差分レビュー用の Hunk セッションへ接続する | [1natsu-hunk](../../skills/1natsu-hunk/SKILL.md) |

## トピック別ガイド

1 ページ 1 テーマの詳しい実践ガイド（動作確認の定義と実行、独立コンテキストレビュー、PR 見守り、一連の出荷ワークフローなど）は、各機能の追加に合わせて順次このディレクトリへ公開していきます。
