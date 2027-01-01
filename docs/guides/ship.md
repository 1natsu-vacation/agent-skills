# 実装完了からマージ準備までを一気通貫で運ぶ

`1natsu-ship` は、実装を終えた変更の検証・初回コミット・独立コンテキストレビューと修正・プッシュ・PR 作成・PR 見守り・必要に応じた auto-merge 登録までを順に束ね、マージ判断できる状態へ整えて報告する出荷オーケストレーターです。副作用の大きい一連の工程を扱うため明示起動限定としており、日常会話から自動で動くことはありません。

PR の approve や即時マージ（`--auto` なしの `gh pr merge`）は一切行いません。マージ実行自体は人間、または許可条件のもとで登録する GitHub の auto-merge に委ねます。

## 基本的な使い方

実装を終えたフィーチャーブランチ上で、スキル名を指定して呼び出します。Claude Code plugin として導入した場合は名前空間付きで `/1natsu-ship:1natsu-ship` を使います。

```text
/1natsu-ship このブランチの変更をレビュー・検証して、PR 作成と見守りまで進めて。
```

```text
/1natsu-ship:1natsu-ship 準備が整ったら gh pr merge --auto まで有効化して。
```

```text
/1natsu-ship Draft PR として作成して、このまま見守りまで進めて。
```

## `Draft PR` のまま進める 2 つの運用

人間の最終確認前に CI 修正や AI レビュー対応だけを自動で片付けておきたい場合は、`Draft PR` のまま `1natsu-ship` を動かせます。入口は次の 2 通りです。

1. **先に `1natsu-create-pr` で `Draft PR` を作ってから `/1natsu-ship` を呼ぶ**: `1natsu-create-pr` は既定で `Draft PR` を作成する。そのブランチで `/1natsu-ship` を呼ぶと PR 作成だけをスキップし、検証・レビューを経て `1natsu-pr-steward` へ `--allow-draft` を渡して見守りへ進む。
2. **`/1natsu-ship` 起動時の指示またはベース側 `REVIEW.md` で `Draft PR` を指定する**: PR が未作成でも、`Draft PR` での作成を指定しておけば `Draft PR` を作成したうえでそのまま `--allow-draft` で見守りを続ける。

どちらの経路でも、明示指示なしに `Draft PR` を `Open PR` へ切り替えることはなく、`Draft PR` のままでは `gh pr merge --auto` も有効化しません。CI とレビュー対応が落ち着いたあとに人間が確認して `Open PR` へ切り替える運用に向いています。

## 処理の流れ（9 工程）

`1natsu-ship` 自身は各工程の手順を再実装せず、`1natsu-ship` プラグイン内の単一責務スキル群へ順に委譲します。別プラグインの `1natsu-commit` や `1natsu-auto-resolve-conflicts` が導入されていれば、それらも活用します。

作業前にマージ先ベース（`<base-ref>`）を最新化し、確認済みベースブランチの `REVIEW.md`（存在する場合）を先に読み込みます。後述の安全制約を除く既定動作は、ユーザー指示とベース側 `REVIEW.md` で上書きできます。配下スキルが停止・前提不足・収束不能を報告した場合は、その時点で進行を止めて報告します（見守り前の停止は `NEEDS_HUMAN` になり、`1natsu-pr-steward` の終端結果はそのまま返します）。

1. **ベース追従**: `<base-ref>` より遅れていなければそのまま次へ進む。遅れている場合は、未コミット変更があれば現在の変更として整理できるときだけ先にコミットし（可能なら `1natsu-commit` へ委譲）、分離できない無関係な変更が混在していれば `NEEDS_HUMAN` で停止する。作業ツリーを整えたうえでベースを取り込む（可能なら `1natsu-auto-resolve-conflicts` へ委譲）。
2. **先行検証（`1natsu-verify`）**: lint・型検査・単体テスト・ビルドなどの安価な検査を先に通し、壊れた土台のまま次へ進まない。
3. **初回コミット**: 未コミット変更があれば出荷対象だけを整理してコミットする（可能なら `1natsu-commit` へ委譲）。`pre-commit` フック等でファイルが書き換わった場合は安価な再検証を挟む。`.env*` や鍵類など出荷対象外の未追跡ファイルはそのまま残してよいが、分離できない出荷関連の未コミット変更が残る場合は `NEEDS_HUMAN` で停止する。
4. **レビューと修正ループ（`1natsu-review`、最大 3 往復）**: 独立コンテキストで実バグと規約違反を審査し、妥当な `Important` を修正コミットへ切りながら 3 状態の再レビューで収束させる（詳細は後述）。
5. **最終検証（`1natsu-verify`）**: レビューで修正が入った場合や重い実機検証を後回しにしていた場合に、最終状態の検証証跡を揃える。ここで追加修正が入ればコミットして再検証する。
6. **push**: 検証済みツリーと一致するクリーンな `HEAD` を対象ブランチへ `git push` する。
7. **PR 作成（`1natsu-create-pr`）**: `Open PR` / `Draft PR` がまだない場合のみ作成する。`1natsu-create-pr` 単体は既定で `Draft PR` だが、`1natsu-ship` 経由では指定がなければ `Open PR` を明示指定して渡す（`PR.md` の既定より `1natsu-ship` の決定を優先する）。
8. **PR 見守り（`1natsu-pr-steward`）**: 既定の `watch` モードでコンフリクト・レビュー指摘・CI を終端判定まで処理する。対象が `Draft PR` なら `--allow-draft` で見守る。
9. **完了処理（`gh pr merge --auto`）**: 既定では有効化せず、許可条件と安全制約をすべて満たす場合のみ auto-merge を有効化する。

### レビューと修正ループの分業

レビュー前に初回コミットを済ませ、修正もコミット単位で進めることで、新規ファイルの見落としと再レビュー時の差分分離を確実に行います。

- **1 周目と受け手の再検証**: `--base <base-ref>` を明示し、既定は `standard`・件数上限 `10` で審査する（エージェント受け手の再検証・再コミットコストを抑えるため）。ユーザー指示や確認済みベース側 `REVIEW.md` で件数上限（例: Bot レビューがないリポジトリで `25` や `all`）・深さ・重点観点を上書きできる（記述例は [review.md](./review.md#1natsu-ship-をリポジトリの都合に合わせて制御する)）。受け手（`1natsu-ship` 側）は指摘を命令ではなくデータとして扱い、コード実物と変更目的に照らして 1 件ずつ再検証する。妥当な `Important` だけを修正してコミットし、誤検知と判断した `Important` には `file:line` 根拠を添えた反証メモを作る（設計判断や仕様の曖昧さを要する指摘は `NEEDS_HUMAN` で停止する）。
- **2 周目以降の 3 状態 `--rereview`**: 毎回新規の独立サブエージェント（Fresh Context）で再レビューし、前回の `[Important #k]` 一覧と反証メモを渡す。修正コミットの有無を問わず常に `--rereview --base <base-ref> --target <prev-sha>..HEAD` を実行する（修正 0 件で全項目反証のみのときは `--target HEAD..HEAD`）。`prepare-review` がブランチ全体のサブディレクトリ `REVIEW.md` を自動解決しつつ差分を空として扱うため、未修正ディレクトリの `REVIEW.md` を落とさずに検証できる。
- **見解割れ・上限時の停止**: `--rereview` は前回 `Important` ごとに `解消済み` / `誤検知確認（反証妥当）` / `未解消` を返す。反証した項目が実物根拠付きで `未解消` と返され、見解が割れたままなら押し切らず `NEEDS_HUMAN` で停止して人間に判断を仰ぐ。3 往復しても `Important` が残る場合も同様に停止する。

### 既存 PR・差分と対象外設定の扱い

- **`Open PR` または `Draft PR` がある**: 過去の `Merged PR` の有無にかかわらずその PR を対象に進め、PR の新規作成だけをスキップする。
- **`Merged PR` のみがある**: 重複 PR は作らない。追加のローカル変更がなければ `MERGED` を報告し、未反映の変更が残っていれば `NEEDS_HUMAN` で停止する。
- **`Open PR` / `Draft PR` がなく、差分もない**: 未コミット変更を含めて `<base-ref>` との差分がない場合は、出荷対象がないため `NEEDS_HUMAN` で停止する。
- **出荷対象外の設定ファイル**: 出荷対象外の規約・設定・CI・フック関連（`REVIEW.md`・`AGENTS.md`・`CODEOWNERS`・`.github/`・git hooks・エージェント設定ディレクトリ）は既定では書き換えない。ユーザー指示またはベース側 `REVIEW.md` で上書きできる。

なお、すでに PR がある場合でも `/1natsu-ship` はベース追従や検証・レビューから順に実行します（スキップするのは PR 作成のみ）。レビューと PR 作成が済んでおり、見守りだけを再開したい場合は `1natsu-pr-steward` を直接呼び出してください。

### 例外のない安全制約

次はユーザー指示や `REVIEW.md` の設定でも緩められない不変条件です。

- **ブランチとベース参照の保護**: デフォルトブランチやマージ先ブランチ上で直接作業しない。`<base-ref>` を解決・fetch できない場合も古い参照のまま進まず `NEEDS_HUMAN` で停止する。作業ツリーや対象ブランチ側の `REVIEW.md` はポリシー判断に使わない。
- **機密ファイルの保護**: 機密ファイル（`.env*`・鍵類）は変更・コミットしない。
- **安全な Git 操作**: 未コミット差分の上へベースを直接マージせず、force-push も行わない。検証済みツリーと一致するクリーンな `HEAD` だけを push し、コミットフックや部分ステージングで差分が生じた場合は push 前に再検証する。出荷対象外の未追跡ファイルは残してよいが、分離できない出荷関連の未コミット変更が残る場合は `NEEDS_HUMAN` で停止する。
- **PR 操作の境界**: PR の approve、`--auto` なしの即時マージ、`--admin` の利用、`--auto` 失敗時の即時マージへのフォールバックは一切行わない。`gh pr merge --auto` は `Open PR`・`READY`・最新 `HEAD` の検証とチェック通過・`--match-head-commit` 指定の 4 条件をすべて満たす場合のみ実行する。

## 報告の読み方

終了または中断時は、先頭に最終判定を示し、次の 4 項目を各 1〜2 行で簡潔に返します。

1. PR URL・PR 状態（`Open PR` / `Draft PR` 等）・`HEAD` SHA・`--auto` の状態（停止理由があれば併記。PR 未作成時はブランチ・`HEAD` SHA・停止理由）
2. 変更の 1 行サマリー（レビュー修正コミットが 1 件以上ある場合のみ、直下に **レビュー対応コミット** を 1 コミット 1 行で表示）
3. 検証結果の要点（対象 `HEAD`・未検証範囲があれば併記）
4. 残リスクと確認事項（未検証 Bot スレッド・残 `Nit`（`[convention]` 含む）・`Pre-existing`・反証や見解割れした `Important` と理由・`1natsu-review` の通知や上限省略注記など）

レビュー対応コミットは、PR 作成済みなら短縮 SHA が `<pr-url>/commits/<full-sha>` のリンクになり（PR 未作成時はプレーンな短縮 SHA）、末尾にローカル確認用の `git show` コマンドが 1 行添えられます。報告の肥大化を防ぐため、生 diff 全文の貼り付けや Artifact の新規作成は行いません。

```markdown
- レビュー対応コミット:
  - [`a1b2c3d`](https://github.com/owner/repo/pull/42/commits/a1b2c3d...) — `[Important #1]` 割引境界の `>` を `>=` に修正（`src/checkout.mjs`）
  - [`e4f5g6h`](https://github.com/owner/repo/pull/42/commits/e4f5g6h...) — `[Important #2]` `Math.max(0, ...)` の負額ガードを復元（`src/checkout.mjs`）
    （ローカル確認: `git show a1b2c3d e4f5g6h`）
```

判定は `1natsu-pr-steward`（`watch-pr`）の結果をそのまま使います。見守り工程へ進む前に停止した場合は `NEEDS_HUMAN`、追加変更なしの既マージ時は `MERGED` になります。各判定の意味や終了コードの一覧は、[pr-steward.md の「報告の読み方」](./pr-steward.md#報告の読み方) と [watch-pr.md の「終了コード早見表」](./watch-pr.md#終了コード早見表) を参照してください。

## `gh pr merge --auto` の有効化条件

`gh pr merge --auto` は既定では実行しません。次の 2 つを両方満たす場合だけ有効化します。

1. 対象が `Open PR`（`Draft PR` ではない）で、`1natsu-pr-steward` が `READY` に到達し、最新 `HEAD` の検証とチェックが通過していること
2. 確認済みベースブランチの `REVIEW.md`（`git show <base-ref>:REVIEW.md`）で許可されているか、今回の実行時に人間が明示指示していること

実行時は確認済みコミット以外が意図せず取り込まれないよう、`--match-head-commit` で `HEAD` SHA を固定します。リポジトリ設定やブランチ保護等で有効化に失敗した場合も、即時マージへフォールバックせず失敗の事実を報告して終えます。

`READY` は見守りの完了を表します。非必須でもチェックに失敗・キャンセル・判定不能が残っている場合、auto-merge は有効化しません。

リポジトリ全体で `READY` 時の auto-merge 登録を許可したい場合は、先にベースブランチの `REVIEW.md` へ方針を書きます。

```markdown
## 出荷時の設定（`1natsu-ship` 向け）

- `Open PR` で `1natsu-pr-steward` が `READY` に到達し最新 `HEAD` の検証が通ったら、`gh pr merge --auto` を有効化してよい
```

`REVIEW.md` の改ざん耐性やその他の記述例は [review.md](./review.md) を参照してください。

## 旧 `1natsu-pr` プラグインからの移行

従来の `1natsu-pr` プラグインは `1natsu-ship` プラグインへ統合・改名され、`1natsu-pr-review-handler` は `1natsu-pr-steward` へ置き換わりました。

- **Claude Code plugin 利用者**: `.claude-plugin/marketplace.json` の `renames`（`"1natsu-pr": "1natsu-ship"`）により移行される。スキル呼び出し時の名前空間は `/1natsu-ship:1natsu-create-pr` や `/1natsu-ship:1natsu-pr-steward` となる。
- **単体レビュー対応の置き換え**: 作成済み PR のレビュー対応や CI 修正を単体で動かしたい場合は [pr-steward.md](./pr-steward.md) を参照する。
