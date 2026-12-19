# 実装完了からマージ準備までを一気通貫で運ぶ

`1natsu-ship` は、実装が終わった変更に対して「検証 → 敵対的レビュー → 最終検証 → コミットとプッシュ → PR 作成 → PR 見守り → マージ可否判定」を順に束ねて進める出荷オーケストレーターです。副作用の大きい一連の工程を担うため明示起動限定となっており、日常会話から自動で動くことはありません。

## 基本的な使い方

実装が完了したフィーチャーブランチ上で、スキル名を指定して呼び出します。plugin として導入した場合は名前空間付きで `/1natsu-ship:1natsu-ship` として起動します。

```text
/1natsu-ship このブランチの変更をレビュー・検証して PR 作成と見守りまで進めて。
```

```text
/1natsu-ship:1natsu-ship マージ準備が整ったら gh pr merge --auto まで有効化して。
```

```text
/1natsu-ship Draft PR のまま作成して、見守りは check モードで確認だけしてほしい。
```

## 実行順序とプリミティブの連携

`1natsu-ship` 自身は各工程の手順を再実装せず、`1natsu-ship` プラグインに含まれる単一責務のスキル群を順に呼び出します。別プラグインのスキル（`1natsu-commit`・`1natsu-auto-resolve-conflicts`）が導入されていればそれらにも委譲します。

1. **安全確認とベース追従**: デフォルトブランチ上での直接作業や変更なしを弾き、確認済みベースブランチの `REVIEW.md` を先読みしたうえで必要に応じてベースへ追従する。
2. **先行検証（`1natsu-verify`）**: lint・型検査・単体テスト・ビルドなどの安価な検査を先に通し、壊れた土台のままレビューへ進まない。
3. **敵対的レビュー（`1natsu-review`、最大 3 往復）**: 独立コンテキストで実バグと規約違反を審査し、妥当な `Important` 指摘を修正して再レビューで収束させる。
4. **最終検証（`1natsu-verify`）**: レビューで修正が入った場合や重い実機検証を後回しにしていた場合に、最終状態の実測証跡を揃える。
5. **コミットとプッシュ**: 未コミット変更があれば整理してコミットし（可能なら `1natsu-commit` へ委譲）、対象ブランチへ `git push` する。
6. **PR 作成（`1natsu-create-pr`）**: オープン PR がまだない場合のみ作成する。`1natsu-create-pr` 単体は既定で Draft だが、`1natsu-ship` 経由ではマージ準備まで運ぶため、明示指定やベース側 `REVIEW.md` の指定がない限り Open（Ready）として作成する。
7. **PR 見守り（`1natsu-pr-steward`）**: 明示的な別モード指定がない限り `watch` モードで起動し、コンフリクト・レビュー指摘・CI を終端判定まで処理する。
8. **Merge-Readiness Gate**: 判定を下し、許可条件を満たす場合のみ `gh pr merge --auto` を有効化して Merge Brief を返す。

すでにオープン PR があるブランチで再実行した場合は、過去のマージ済み PR の有無にかかわらずそのオープン PR を対象に進め、PR の新規作成をスキップして見守り工程へ移ります。オープン PR がなくすでにマージ済みの PR があるブランチでは重複 PR を作らず、追加のローカル変更がなければ `MERGED`、未反映の変更があれば `NEEDS_HUMAN` として報告します。

## Merge-Readiness Gate と Merge Brief

終了時または中断時は、先頭に次の判定を示したうえで Merge Brief（PR URL・`HEAD` SHA・`--auto` 有無・1 行要約・検証の生証跡・残リスクや確認事項・必要な場合の Undo 要点）を返します。

| 判定          | 意味                                                                                           |
| ------------- | ---------------------------------------------------------------------------------------------- |
| `READY`       | `1natsu-pr-steward` が `READY` に到達し、Draft ではなく、全検証とチェックが通過した状態        |
| `NEEDS_HUMAN` | レビュー 3 往復未収束、曖昧な衝突、Draft・他者 PR・承認待ち・未検証 Bot スレッド等で判断が必要 |
| `BLOCKED`     | デフォルトブランチ直作業、前提能力不足、ベース参照不可、検証連続失敗、`watch-pr` の異常終了    |
| `MERGED`      | 確認時点で対象 PR がすでにマージ済みだった状態（追加のマージ操作は行わない）                   |

## `gh pr merge --auto` の有効化条件

`gh pr merge --auto` は既定では実行しません。次の 2 つを両方満たす場合だけ有効化します。

1. 最終判定が `READY` であること（Draft PR や未解決項目が残る状態では実行しない）
2. 確認済みベースブランチの `REVIEW.md`（`git show <base-ref>:REVIEW.md`）で許可されているか、今回の起動時に人間が明示指示していること

実行時は確認済みコミット以外が意図せず取り込まれないよう `--match-head-commit` で `HEAD` SHA を固定し、`--admin` の利用や `--auto` 失敗時の即時マージへのフォールバックは行いません。対象ブランチ側で書き換えた `REVIEW.md` はポリシー判断に使いません。リポジトリ全体で `READY` 時の自動マージ登録を許可したい場合は、先にベースブランチの `REVIEW.md` へ方針を記述します。

```markdown
## 出荷時の設定（`1natsu-ship` 向け）

- Merge-Readiness Gate が `READY` のときは `gh pr merge --auto` を有効化してよい
```

`REVIEW.md` の改ざん耐性やその他の記述例は [review.md](./review.md) を参照してください。

## 旧 `1natsu-pr` プラグインからの移行

従来の `1natsu-pr` プラグインは `1natsu-ship` プラグインへ統合・改名され、`1natsu-pr-review-handler` は `1natsu-pr-steward` へ置き換わりました。

- **Claude Code plugin 利用者**: `.claude-plugin/marketplace.json` の `renames`（`"1natsu-pr": "1natsu-ship"`）により移行される。スキル呼び出し時の名前空間は `/1natsu-ship:1natsu-create-pr` や `/1natsu-ship:1natsu-pr-steward` となる。
- **単体レビュー対応の置き換え**: 作成済み PR のレビュー対応や CI 修正を単体で動かしたい場合は [pr-steward.md](./pr-steward.md) を参照する。
