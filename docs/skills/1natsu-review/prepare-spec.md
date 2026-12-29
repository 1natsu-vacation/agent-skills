# `prepare-review` スクリプト仕様

`1natsu-review` の決定論的な前処理とプロンプト合成を担うスクリプト群の実装仕様を定義する。レビュー手法の背景は [review-methodology.md](./review-methodology.md)、信頼境界の詳細は [security-and-trust-boundary.md](./security-and-trust-boundary.md) を参照する。

## エントリポイントと物理構成

- **エントリパス**: `skills/1natsu-review/scripts/prepare-review/prepare-review.mts`
- **ランタイム制約（Node-only・依存ゼロ）**: `node:*` 標準ライブラリのみを使用する（`node:util` `parseArgs`、`node:child_process` `execFileSync`、`node:fs`、`node:path`、`node:os`、`node:crypto`）。`Bun.*` API、外部 npm 依存、バイナリ同梱は禁止する。この制約は [repo-quality-contract.test.ts](../../../tests/repo-quality-contract.test.ts) と [tsconfig.scripts.json](../../../tsconfig.scripts.json) によって機械強制されている。

### TypeScript モジュール分割（6 ファイル）

`skills/1natsu-review/scripts/prepare-review/` 配下を責務別の `.mts` モジュールへ分割する。

| ファイル             | 責務                                                                                                                                                                                                             |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prepare-review.mts` | `#!/usr/bin/env node` を備えた薄いエントリシム。`cli.mts` の `main()` を呼び出し、終了コードを設定する                                                                                                           |
| `cli.mts`            | CLI 引数パース（`-h` / `--help` 含む）、排他・範囲バリデーション、`USAGE_TEXT` 出力、`runPrepare` / `main` による前処理オーケストレーション、stdout JSON 出力と終了コード制御                                    |
| `types.mts`          | `ReviewContext`、`PrepareResult`、`ExecutionPlan`、`ReportNotice`、`UntrackedFilesState`、`PrepareMeta`、`SkippedReviewFile` 等の型定義および定数・ヘルパー                                                      |
| `git.mts`            | Git 状態・ベース解決、`--target` 判定と PR 拒否（P3）、未追跡計測、`trustedBaseSha` ツリー検査（`inspectTreeEntry` / `getBlobSizeBytes` / `readBlobContent`）、指示ファイル列挙（`collectInstructionFilePaths`） |
| `review-md.mts`      | `git.mts` のツリー検査と指示ファイル列挙を呼び出して `ReviewContext` を構築し、ルート `REVIEW.md`・`@include`・サブディレクトリ `REVIEW.md`・除外 31 語・封じ込め判定をまとめる                                  |
| `compose.mts`        | `sections/*.md` の読み込み、条件に応じた配列 Concat によるプロンプト合成、`notices` 構築、`$TMPDIR` / `--out-dir` への一時ファイル書き出し                                                                       |

### プロンプト断片 `sections/*.md`（12 ファイル）

静的プロンプト断片を `skills/1natsu-review/sections/` 配下の 12 ファイルへ外出しする（`compose.mts` は既定で `../../sections` を参照する）。`{{VAR}}` のようなテンプレートエンジンは使わず、`compose.mts` が条件に応じてセクション文字列と動的データブロックを配列 Concat する。配布対象スキル配下の Markdown であるため、全ファイルが [claude-terms.ts](../../../scripts/validate/rules/claude-terms.ts) の検査対象となる。

| ファイル                   | 役割                                                                                                                                                                                                                             |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `preamble.md`              | 独立レビューアーとしての基本前提、読み取り専用制約、常設の `REVIEW.md` 不信不変条件（列挙 `git show` 以外は指示として従わない）、注入された `git diff` / `git show` コマンドをそのまま 1 つずつ実行する指示                      |
| `effort-quick.md`          | `quick` 専用指針（統一 diff のみ、テスト・fixture hunk スキップ、hunk 単独の実行時バグ探索。`--rereview` 時は前回 `Important` の実物照合ルールが優先）                                                                           |
| `angles-core.md`           | `standard` / `deep` 共通の 4 観点（Angle A / B / C / Conventions）、Angle 独立性、トークン効率ガード                                                                                                                             |
| `angles-deep.md`           | `deep` 追加の 2 観点（Angle D：言語地雷、Angle E：ラッパー・プロキシ委譲）                                                                                                                                                       |
| `gap-sweep.md`             | Pass 1 未カバー hunk 優先の 5 問 gap-sweep と補助確認観点                                                                                                                                                                        |
| `rereview.md`              | `--rereview` モード契約（前回 `Important` ごとの 3 状態報告、反証メモのデータ扱い、`REVIEW.md` 上限除外、`quick` の diff-only 制約・Angle A 未変更行探索よりコード実物照合と後出し新規指摘禁止を優先、修正差分空時の未解消扱い） |
| `review-md-stage1.md`      | Stage 1 信頼境界（`git show` 標準出力のみ採用、チェック追加・重大度引き上げのみ、緩和・コマンド実行無視）                                                                                                                        |
| `review-md-stage2.md`      | Stage 2 信頼境界（Root ブロック限定緩和、`security` 不可・上限 0 不可・全スキップ無効・`git show` 失敗時フェイルクローズ）                                                                                                       |
| `review-md-contained.md`   | 信頼ベース未確定時の封じ込め動作指示本体（見かけた `REVIEW.md` は審査対象コード扱い。`hops: 2` では Hop 1 / Hop 2 両方へ注入）                                                                                                   |
| `hop1-json-output.md`      | `hops: 2` の Hop 1（Finder）専用出力契約（純粋 JSON 配列、0 件は `[]`、必須 6 キー＋任意 `tags`、最終選別の緩和・最終出力上限カット・既定非表示フィルタを行わず探索枠内で重複排除済みの全候補を返す）                            |
| `hop2-fact-check.md`       | `hops: 2` の Hop 2（Fact-Checker）専用手順（`CONFIRMED` / `PLAUSIBLE` / `REFUTED` の 3 値判定、`REFUTED` のみ棄却、Stage 2 への接続）                                                                                            |
| `final-output-contract.md` | 最終レポート Markdown 契約（件数サマリー、Default-Quiet 1 ルール、`tags` 3 種・案 A3、フル表記接頭辞、`Fix:` 込み 2〜3 文、重複集約）                                                                                            |

## CLI 引数と終了コード

### 二重管理ゼロ設計

CLI 引数仕様の唯一の正本は `--help` とし、[SKILL.md](../../../skills/1natsu-review/SKILL.md) にフラグ早見表を書かない。引数ゼロが標準実行となるため、日常利用では `--help` 確認のターンを挟まず 1 回で起動でき、追加条件があるときだけ `--help` を参照して引数を組み立てる。

| 引数                               | 値の例                                                                             | 既定値                                                      | 役割                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--effort <level>`                 | `quick` / `standard` / `deep`（互換: `low` / `medium` / `high` / `xhigh` / `max`） | `standard`                                                  | 探索の広さと Pass 1 / 最終合計上限を決定                                                                                                                                                                                                                                                                                                                                                                                |
| `--fact-check` / `--no-fact-check` | フラグ                                                                             | `deep` は ON、他は OFF（`--rereview` 時は全 effort で OFF） | 独立 2 ホップ 3 値検証の明示 ON / OFF。`--rereview --fact-check` の同時指定は非 0 終了（案 R1）                                                                                                                                                                                                                                                                                                                         |
| `--base <ref>`                     | `origin/main`, `main`, SHA                                                         | 自動解決                                                    | 比較元ベース参照の明示指定（解決不能時は非 0 終了）                                                                                                                                                                                                                                                                                                                                                                     |
| `--target <spec>`                  | `HEAD~2..HEAD`, `src/auth.ts`                                                      | `<diffBaseRef>...HEAD` ＋ `git diff HEAD`                   | レビュー対象の明示指定                                                                                                                                                                                                                                                                                                                                                                                                  |
| `--rereview`                       | フラグ                                                                             | OFF                                                         | 再レビュー収束モードへ切替（前回指摘一覧は親が起動メッセージへ直接添えるため `--previous-findings` 引数は設けない）                                                                                                                                                                                                                                                                                                     |
| `--max-findings <n\|all>`          | `10`, `3`, `all`                                                                   | effort 既定（`4` / `25` / `25`）                            | 最終合計上限の上書き。`hops: 1` では `standard` / `deep` の Pass 1 上限も `N` 以下へキャップし、`all` 時は Pass 1 上限（`10` / `15`）と各観点目安（`6` / `8`）を維持して最終合計上限を撤廃する（`quick` は `N` / `all` を直接適用）。`hops: 2` では Hop 1 に既定の探索枠と棄却バッファ（`quick`: `max(4, N)`、`standard`/`deep`: 既定の観点・Pass 1 上限＋`max(25, N)`）を維持し、最終出力上限カットは Hop 2 のみで行う |
| `--include-nits`                   | フラグ                                                                             | OFF（全 effort 直交・案 B1）                                | 既定非表示の通常 `Nit` を表示対象へ追加                                                                                                                                                                                                                                                                                                                                                                                 |
| `--include-pre-existing`           | フラグ                                                                             | OFF（全 effort 直交・案 B1）                                | 既定非表示の通常 `Pre-existing` を表示対象へ追加                                                                                                                                                                                                                                                                                                                                                                        |
| `--focus <text>`                   | 自由記述                                                                           | なし                                                        | ユーザー指定の注目観点メモをプロンプトへ注入                                                                                                                                                                                                                                                                                                                                                                            |
| `--out-dir <dir>`                  | ディレクトリパス                                                                   | `$TMPDIR`                                                   | 生成プロンプトの出力先上書き                                                                                                                                                                                                                                                                                                                                                                                            |
| `-h`, `--help`                     | フラグ                                                                             | —                                                           | 全対応フラグ・直交性の組み立て例・終了コードを表示                                                                                                                                                                                                                                                                                                                                                                      |

- `--fix` と `--comment` は不採用（案 F1）であり、未知フラグとして非 0 終了する。
- `--rereview` は全 effort（`quick` / `standard` / `deep`）で許可する。`--rereview --effort deep`（`--fact-check` 未指定）と `--rereview --no-fact-check` はエラーにせず、`execution.hops: 1` で正常実行する。

### 終了コード仕様

- **`0`（正常終了）**:
  - `-h` / `--help` 表示時（ヘルプテキストを出力）。
  - `status: "no-changes"` または `status: "ready"` で準備が完了したとき（余計なログや ANSI エスケープを一切含まない単一の有効な JSON `PrepareResult` を stdout へ出力）。
- **`1`（実行時・前提条件エラー）**:
  - 明示 `--base` の解決不能、PR 番号/URL 指定（P3）、差分ベース未解決かつ `--target` 省略、差分取得や git / I/O エラー。
- **`64`（CLI 利用エラー）**:
  - 未知フラグ（`--fix` / `--comment` 含む）、不正なオプション値、`--rereview --fact-check` 同時指定などの排他違反。
- 非 `0`（`1` / `64`）終了時は、stderr にエラー理由（必要に応じ `--help` 案内や安全チェックアウト案内）を出力し、**stdout は完全に空**とする（壊れた JSON を吐かない）。

## データ型契約

### 内部不変モデル `ReviewContext`

`prepare` は起動直後に一度だけ `ReviewContext` を解決し、以降の全解決関数・合成関数・stdout 出力はこの不変オブジェクトだけを参照する（モジュールグローバルの可変状態を持たない）。

```ts
type TrustSource =
  | "explicit-base" // 明示 --base <ref> を解決できた
  | "origin-head" // リモートあり環境で refs/remotes/origin/HEAD を解決できた
  | "local-default" // 純ローカル環境で一意かつ非カレントの main/master を解決できた
  | "untrusted"; // 上記いずれにも該当しない（封じ込め判定へ）

type TargetKind = "default" | "revision-range" | "path";

type ReviewMdStatus = "applied" | "contained" | "none";

interface SkippedReviewFile {
  path: string;
  reason: "size-limit" | "file-limit" | "symlink";
  scope: "root-include" | "root" | "subdirectory";
}

type UntrackedFilesState =
  | { status: "not-applicable" } // revision-range / path 指定時
  | { status: "none" } // default 指定で未追跡 0 件
  | { status: "ignored"; count: number; notice: string }; // default 指定で未追跡あり

type ReviewScope =
  | { kind: "diff"; commands: string[] }
  | { kind: "path-audit"; targetPath: string; reason: "empty-diff" | "no-base" }
  | { kind: "rereview-diff"; commands: string[] }
  | { kind: "rereview-rebuttal-only" };

interface CapPlan {
  finderPerAngleCap: number | null;
  finderPass1Cap: number | null;
  finderTotalCap: number | null;
  finalOutputCap: number | null;
}

interface ReviewContext {
  hasRemote: boolean;
  hasOriginRemote: boolean;
  currentBranch: string | null; // detached HEAD は null
  diffBaseRef: string | null;
  trustedBaseSha: string | null;
  trustSource: TrustSource;
  targetKind: TargetKind;
  targetSpec: string | null;
  scope: ReviewScope;
  diffEmpty: boolean;
  reviewMdStatus: ReviewMdStatus;
  reviewMdWarning: string | null; // 内部専用。PrepareResult トップレベルや meta へは露出しない
  rootReviewCommands: string[];
  subdirReviewCommands: string[];
  instructionFilePaths: string[];
  skippedReviewFiles: SkippedReviewFile[];
  untrackedFiles: UntrackedFilesState;
}
```

### `ReviewScope` と `CapPlan` の解決ルール

- **`ReviewScope`（4 値判別共用体）**: 生のフラグ群を各関数で場当たり `if` 分岐せず、`buildReviewContext` が 1 箇所で不変の `scope` を構築する。プロンプト合成時は Finder 用（`buildFinderTargetBlock`）と Fact-Checker 用（`buildFactCheckerTargetBlock`）を分離し、全バリアントを網羅的に扱う。
  - `--rereview` 時: 差分ありなら `rereview-diff`、差分空なら `rereview-rebuttal-only` とする。後者では探索セクション（`effort-quick.md` / `angles-*.md` / `gap-sweep.md`）、プロジェクト指示ファイル候補ブロック、Pass 1／各観点／最終合計の上限行を省略する。
  - 通常時: `path` 指定かつ `diffBaseRef === null` なら `path-audit`（`reason: "no-base"`。空差分と誤認させない）、`path` 指定かつ差分空なら `path-audit`（`reason: "empty-diff"`）、それ以外は `diff`。
- **`CapPlan`（`resolveCaps(effort, hops, maxFindings)`）**:
  - `hops: 1`: `quick` は `N` / `all` を直接適用（`perAngle: null`）。`standard` / `deep` は `pass1 = min(default, N)`（`all` 時は `default`）、`perAngle = min(default, pass1)`、`total = final = N | null | default`。
  - **`hops: 2`**: Hop 1 に少なくとも effort 既定枠を棄却バッファとして維持する。`quick` は `pass1 = total = max(4, N)`（`all` 時は `null`）とする。`standard` / `deep` は `perAngle`・`pass1` を既定値のまま、`total = max(25, N)`（`all` 時は `null`）とする。`finalOutputCap` のカットは Hop 2 のみで行う。

### stdout JSON 契約 `PrepareResult`

状態依存のオプショナル項目（`reviewMdWarning?`、`untrackedIgnoredCount`、`factCheckerPromptPath?`）をトップレベルへ並べず、判別共用体で不正状態を型レベルに排除する。

```ts
type ReportNotice = {
  level: "warning" | "info";
  code: "review-md-contained" | "review-md-skipped" | "untracked-ignored";
  message: string;
};

type ExecutionPlan =
  | {
      hops: 1;
      finderPromptPath: string;
    }
  | {
      hops: 2;
      finderPromptPath: string;
      factCheckerPromptPath: string;
    };

type PrepareMeta = {
  effort: "quick" | "standard" | "deep";
  rereview: boolean;
  targetKind: TargetKind;
  diffBaseRef: string | null;
  trustedBaseSha: string | null;
  trustSource: TrustSource;
  reviewMdStatus: ReviewMdStatus;
  skippedReviewFiles: SkippedReviewFile[];
  untrackedFiles: UntrackedFilesState;
};

type PrepareResult =
  | {
      status: "no-changes";
      notices: ReportNotice[]; // untracked-ignored のみ（差分なしのため review-md 系は積まない）
      untrackedFiles: UntrackedFilesState;
    }
  | {
      status: "ready";
      execution: ExecutionPlan;
      notices: ReportNotice[]; // review-md-contained → review-md-skipped → untracked-ignored の順
      cleanupPaths: string[]; // $TMPDIR / --out-dir を問わず生成した全プロンプトファイル
      meta: PrepareMeta;
    };
```

### `PrepareResult` の不変条件

- **`status: "no-changes"`**: 初回レビュー（`--rereview` なし、`path` 指定なし）で追跡差分が完全に空のときに返す。一時ファイルを一切生成せず、`execution` / `cleanupPaths` / `meta` を含めない。`notices` には `untracked-ignored` のみを積み、`review-md` 系は積まない（新規ファイル作成後の `git add` 忘れを知らせるため）。
- **`notices` の構築順（`status: "ready"`）**: 純粋関数 1 箇所で ① `review-md-contained`（`warning`）→ ② `review-md-skipped`（`warning`）→ ③ `untracked-ignored`（`info`）の順に積む。該当 0 件なら `[]`。
- **2 ファイル同時生成**: `execution.hops === 2` のとき、初回 1 回のスクリプト実行で `finderPromptPath` と `factCheckerPromptPath` の両方を書き出す（2 回目のスクリプト実行は不要）。

## `--target <spec>` 種別と `--rereview` 空差分判定

| 入力種別                     | 例                                               | `prepare` の振る舞い                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 外部参照（PR 番号 / PR URL） | `123`, `#123`, `https://github.com/.../pull/123` | **P3（非 0 終了）**: `gh` やネットワークを叩かず即座に非 0 終了し、stderr に作業ツリーを汚さない形でのチェックアウト（クリーン確認後の `gh pr checkout` や別 worktree、必要ならユーザー確認）を案内する                                                                                                                                                                                                                                                                                                                                 |
| Git revision range           | `HEAD~1..HEAD`, `main...feature`                 | 明示レンジのみを対象とし、未コミット変更や未追跡ファイルを混ぜない。`untrackedFiles` は `{ status: "not-applicable" }`                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ファイル／ディレクトリパス   | `src/auth.ts`, `src/billing/`                    | 相対パスは実行時の `cwd` 基準で解決する。差分があるパスは差分＋ファイル文脈をレビューする。差分が空の場合（`reason: "empty-diff"`）または比較ベースが未解決の場合（`reason: "no-base"`）は `no-changes` にせず、`path-audit` として `status: "ready"` を返す（`no-base` では比較ベース未解決のため全体監査を実施する旨を明記し、空差分と誤認させない）。ディレクトリ指定時は `changed.paths` と `[target.spec]` を和集合にしてサブディレクトリ `REVIEW.md` と指示ファイルを解決する。`untrackedFiles` は `{ status: "not-applicable" }` |

### パス安全クォート・移動検知・`--rereview` 和集合

- **シェル安全クォートとリテラル pathspec**: 生成する `git diff` / `git show` の引数に空白・`()`・`[]` 等が含まれる場合は POSIX シングルクォートでエスケープする。さらに `--target <path>` のパスに Git の pathspec 特殊文字（`[]`・`*`・`?`・`\`・先頭 `:`）が含まれる場合は `:(literal)` を付与する。内部 `git diff` 呼び出しでも `:(literal)` を強制し、失敗時はサイレント無視せず非 0 終了する。
- **シンボリックリンク境界**: `--target` 解決時は実体パス（未存在時は既存の上位ディレクトリ実体）を `realpathSync` で検証し、リポジトリルート外を指すリンクや壊れたリンクを拒否する。
- **リネーム元の保持**: 変更ファイル列挙の `git diff --name-only` には常に `--no-renames` を付与し、`git mv src/old/a.ts src/new/a.ts` のような移動でも移動元ディレクトリの `REVIEW.md` を保持する。
- **`--rereview` のブランチ全体和集合**: `rereview === true` かつ `diffBaseRef !== null` のときは、`--target` 種別を問わずブランチ全体の変更を探索元へ和集合する。対象は `<diffBaseRef>...HEAD` と `git diff HEAD` であり、0 件修正（`--target HEAD..HEAD`）の場合と一部修正＋一部反証の場合の両方で、未修正ディレクトリの `REVIEW.md` を落とさない。
- **非 `origin` リモートの警告文**: `contained` 警告で `git remote set-head origin --auto` を案内するのは `origin` リモートが実在するとき（`hasOriginRemote === true`）に限定する。`upstream` のみ等の環境では `--base <branch>` のみを案内する。

### `--rereview` で修正差分が空のとき

`--rereview` は `status: "no-changes"` へショートサーキットせず、常に `status: "ready"`（`execution.hops: 1`）を返す。明示された `revision-range`（例: `HEAD..HEAD`）の差分が空の場合、またはブランチ全体差分が空の場合は `scope: { kind: "rereview-rebuttal-only" }` とする。このとき探索セクション・プロジェクト指示ファイル候補ブロック・Pass 1／各観点上限をすべて省略し、前回 `Important` の 3 状態報告・`未解消` 再掲の上限除外ルールだけを残す。あわせて diff 取得コマンドを「修正差分が空であるため、コード実物で裏付けられた妥当な反証が示されていない前回 `Important` は `未解消` として報告せよ」へ差し替える。

## 未追跡ファイル・出力先・`cleanupPaths`

- **未追跡ファイルの扱い（`git diff HEAD` 統一）**: 未ステージの新規ファイルはレビュー対象外とし、安全フィルタやスナップショット機構は持たない。新規ファイルは `git add` でステージするだけで、コミットや `pre-commit` hook を伴わずに `git diff HEAD` へ乗る。`default` ターゲット時のみ `git ls-files --others --exclude-standard` で件数を計測する。1 件以上あれば `untrackedFiles: { status: "ignored", count, notice }` と `notices`（`untracked-ignored`、`git add` 案内込み）を生成し、`.gitignore` 一致ファイルは数えない。
- **出力先（`$TMPDIR` 既定 / `--out-dir` フォールバック）**: 既定では `$TMPDIR` 配下へ書き出し、ワークスペースと `git status` を汚さない。`$TMPDIR` をサブエージェントが読めないハーネスでは `--out-dir <dir>` へフォールバックする。既存ファイルを上書きしない一意プレフィックス名を使い、`untrackedFiles` の件数計測はプロンプトファイル書き出し前に行う（かつ専用プレフィックス名を除外する）ことで一時ファイル自身の混入を防ぐ。
- **`cleanupPaths` 統一削除契約**: `$TMPDIR` と `--out-dir` を問わず、生成した全プロンプトファイル（1 本または 2 本）を常に `cleanupPaths` へ格納する。親エージェントは正常終了・エラー・中断のいずれでも `cleanupPaths` を削除し、ワークスペースと一時ディレクトリを汚染しない。

## 親エージェントの駆動フローと Layer 1 検証

親エージェントは `finderPromptPath` の中身を読まず、stdout JSON の宣言通りに分岐する。

1. `status: "no-changes"` → `notices`（あれば）＋「変更なし・指摘なし」を返して終了。
2. `status: "ready"` かつ `execution.hops === 1` → 独立サブエージェント 1 体へ `finderPromptPath` を渡して実行し、`notices`（あれば）を冒頭に出力してから返答を返す。
3. `status: "ready"` かつ `execution.hops === 2` → Hop 1（Finder）へ `finderPromptPath` を渡す。返答が `[]` なら Hop 2 を起動せず `notices`（あれば）＋ `指摘: 0 件（Important: 0 / Pre-existing: 0 / Nit: 0）— 指摘なし` で終了。1 件以上なら候補 JSON 原文を要約・編集・反論せずそのまま `factCheckerPromptPath` と一緒に Hop 2（Fact-Checker）へ渡し、`notices`（あれば）を冒頭に出力してから返答を返す。
4. 全経路で最後に `cleanupPaths` を削除する。

これらの決定論仕様は、ネットワークや LLM を使わない使い捨て `$TMPDIR` git リポジトリ上で `tests/1natsu-review/`（`bun test`）により検証する。対象にはベース解決 6-A'、`REVIEW.md` 解決・除外 31 語・上限・symlink、`PrepareResult` 構造、`ReportNotice[]` 順序、直交マトリクス、案 R1、案 N1、P3、`cleanupPaths` を含める。
