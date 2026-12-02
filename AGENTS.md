# Agent Skills Repository

このリポジトリはコーディングエージェント向けのスキル集を管理する。`CLAUDE.md` は本ファイルへの symlink として配置している。

## 開発環境のセットアップ

クローン直後や新しいワークツリーでは、作業を始める前にそのルートで [README.md の開発手順](./README.md#development-setup) を実行する。

## リポジトリ構成

```text
.agents/skills/
└── <skill-name>/SKILL.md   # Internal skill の正本（配布対象外）
.claude-plugin/
└── marketplace.json        # スキルを plugin（install の束）に分ける配布マニフェスト
.claude/skills/
└── <skill-name>            # Claude Code 向け symlink（.agents/skills/ を参照）
docs/
├── distribution-policy.md  # 配布チャネル選定の判断・経緯と上流仕様の参照先
└── local-verification.md   # マージ前のローカル実機検証手順
evals/
└── <skill-name>/           # Eval 定義
eval-fixtures/
└── <domain>/               # Eval の入力資産
skills/
└── 1natsu-<skill-name>/
    └── SKILL.md            # 配布対象スキル（YAML frontmatter + Markdown 本文）
```

## スキル作成の規約

- **命名とプレフィックス**: `skills/` 配下の配布対象スキルには、名前衝突を防ぐため必ず `1natsu-` プレフィックスを付ける。`.agents/skills/` 配下の Internal skill は配布されないため対象外とする。
- **ディレクトリ名との一致**: ディレクトリ名と `SKILL.md` の `name` フィールドを一致させる（例: `skills/1natsu-commit/SKILL.md` なら `name: 1natsu-commit`）。
- **スコープと汎用性**: 1スキル1トピックに絞り、内容はエージェント非依存に保つ。Claude Code、Cursor、Cline、Codex などで横断的に使える構成とする。
- **発動条件の明記**: `description` にはスキルの発動条件を具体的に書き、エージェントが利用可否を判断できるようにする。
- **必須 frontmatter**: `license: MIT` と `metadata`（`author`、`version`）を必ず含める。スキルを更新したら `metadata.version` をインクリメントする。
- **Internal skill の隔離**: リポジトリ管理の Internal skill は `.agents/skills/<name>/SKILL.md` を正本とし、Claude Code 向けに `.claude/skills/<name>` へ相対 symlink を張る。frontmatter に `metadata.internal: true` を付け、配布チャネルから自動的に隠す。
- **配布一覧の同期**: 配布対象スキルを追加・削除したら、`.claude-plugin/marketplace.json` の該当 plugin の `skills[]` と [README.md](./README.md) の一覧を必ず更新する。登録が漏れると Claude Code plugin チャネルに載らず、Vercel `skills` の UI では "Other" に落ちる（詳細は「marketplace.json の規約」を参照）。

### SKILL.md テンプレート

```markdown
---
name: 1natsu-skill-name
description: When this skill should be activated and what it does.
license: MIT
metadata:
  author: 1natsu
  version: "1.0.0"
---

# Skill Title

## When to Use
- Activation criteria

## Content
- Guidelines, rules, examples
```

## 検証とテスト

変更時は次のコマンドで静的検証と配布確認を進める。

```bash
bun run check                                 # 常設の静的検証を一括実行（validate + lint:text）
bun run validate                              # 構造・整合性検証（frontmatter・marketplace.json・README.md・相対リンク・Claude 固有要素など）
bun run lint:text                             # en/ja 自然言語 Lint（textlint）
bun test                                      # validate スクリプトの単体テスト
bunx skills add . --list                      # スキルの認識確認（Internal skill の非表示と plugin のグループ表示も確認可）
bunx skills add . -g -y                       # グローバルインストール
gh skill publish --dry-run .                  # Agent Skills 仕様への準拠をリポジトリ全体で検証（要 gh CLI v2.90.0+）
claude plugin validate .                      # marketplace.json のスキーマと renames の循環・終端を検証
```

互換チャネルはデフォルトブランチを追従するため、**`main` へのマージが実質の公開**になる。壊れた状態を配らないよう、配布物の実機確認はブランチのまま（push 不要）ローカルパスで済ませる。手順と注意点は [docs/local-verification.md](./docs/local-verification.md) を参照する。

## 品質検証と Evals

品質検証は次の2層で役割分担する。

- **常設の静的検査（Layer 1）**: `bun run check` が担う。`bun run validate`（`scripts/validate.ts` による構造・整合性検証）と `bun run lint:text`（textlint による en/ja 自然言語 Lint）を、トークン消費なし・決定論で実行する。`validate` は frontmatter、`marketplace.json`、`README.md`、相対リンク、配布スキルへの意図しない Claude Code 固有要素の混入などを検査する。
- **動的 Eval（Layer 2）**: `anthropics/skills` の `skill-creator` を汎用スキルとして利用する。テスト実行・採点・比較・集計・HTML ビューアはエージェント非依存の手順と純粋 Python で動作する。`claude -p` に依存する Description Optimization（`scripts/run_loop.py`）のみ Claude Code 限定の任意ステップとして扱う。
<<<<<<< ours
  - **導入と復元**: 外部スキルは `skills-lock.json` で pin して管理する。導入される実体や symlink（`.agents/skills/skill-creator` や `.claude/skills/skill-creator` など）は `node_modules/` と同じく `.gitignore` 対象とする。クローン後や新規環境では `bun run setup:skills` で復元する。更新時は配布対象 `skills/` への誤 symlink を防ぐため、対象エージェントを明示する。具体的には `bun x skills add anthropics/skills --skill skill-creator -a claude-code antigravity codex -y` のように実行する。
  - **実行**: スキル本体は `skills/<name>/SKILL.md`、eval 定義は `evals/<name>/evals.json` を指定し、`skill-creator` の手順でテスト実行・ベンチマーク集計・レビューを進める。
||||||| base
  - **導入と復元**: 外部スキルは `skills-lock.json` で pin して管理する。導入される実体や symlink（`.agents/skills/skill-creator` や `.claude/skills/skill-creator` など）は `node_modules/` と同じく `.gitignore` 対象とする。クローン後や新規環境では `bun run setup:skills` で復元する。更新時は配布対象 `skills/` への誤 symlink を防ぐため、対象エージェントを明示する。具体的には `bun x skills add anthropics/skills --skill skill-creator -a claude-code antigravity codex -y` のように実行する。
  - **実行**: 対象スキルの `evals/evals.json` を指定し、`skill-creator` の手順でテスト実行・ベンチマーク集計・レビューを進める。
=======
  - **復元と更新**: 外部スキルは `skills-lock.json` で pin して管理する。復元は[開発環境のセットアップ](#開発環境のセットアップ)を参照する。更新時は配布対象 `skills/` への誤 symlink を防ぐため、対象エージェントを明示する。具体的には `bun x skills add anthropics/skills --skill skill-creator -a claude-code antigravity codex -y` のように実行する。
  - **実行**: 対象スキルの `evals/evals.json` を指定し、`skill-creator` の手順でテスト実行・ベンチマーク集計・レビューを進める。
>>>>>>> theirs

### Eval 資産の配置ルール

- **eval 定義**: ルートの `evals/<name>/evals.json` に置く。Vercel `skills add` はスキルディレクトリを再帰的にコピーするため、配布対象の `skills/<name>/` から eval 資産を分離する。
- **fixture（eval の入力資産）**: 生成スクリプトと静的ツリーは `eval-fixtures/<ドメイン>/` に置き、git で管理する。定義中の `fixture` はリポジトリルートからの相対パスとする。
  - 生成スクリプトを実行するプロンプトでは、`<fixture>` をスクリプトの絶対パスに置き換える。
  - 静的ツリーの `files` は fixture ディレクトリからの相対パスとして解決する。
- **実行結果（iteration 出力）**: `skills/<name>-workspace/` に置く。`.gitignore` 対象であり、絶対パスや一時状態を含む**再生成可能物のみ**を置く。fixture はここに置かない。

### 比較 eval の設計知見

有能な executor は旧版スキルでも即興でギャップを埋めて正解に到達しうる。そのため、新旧スキルの挙動差を測るアサーションは、executor が即興できない**手続き的・構造的要素**（例: 2段コミット規約）に置く。挙動差が出なくても、正しい手順の明示化・bail-out 規律・弱い executor への恩恵はスキル変更の正当化理由として別途成立する。

## 配布チャネルとマニフェスト運用

**`git push` はリポジトリ更新であって公開ではない。** 正規の公開チャネルは `gh skill publish` のみとする。

- **公式公開チャネル**: `gh skill publish`（手動・対話モード、要 gh CLI v2.90.0+）。GitHub Release と semver タグを作成する。
- **互換チャネル（デフォルトブランチ追従、リリースタグではない）**:
  - Vercel `skills` 互換（`bunx skills` / `npx skills add`）
  - apm（Skill collection として認識される。`apm install --skill` で個別スキル取得、`apm.yml` 不要）
  - Claude Code plugin marketplace（`.claude-plugin/marketplace.json`、`/plugin marketplace add`）

公開手順は Internal skill の `.agents/skills/publish-this-repo` に集約している。エージェントに「公開して」と伝えれば自動でガイドする。チャネル選定の判断・経緯（apm の維持理由と再検討トリガー、運用形態、plugin 設計根拠）は [docs/distribution-policy.md](./docs/distribution-policy.md) を参照する。

### marketplace.json の規約

`.claude-plugin/marketplace.json` は Claude Code の install 単位（plugin＝スキルの束）と、Vercel `skills` のインタラクティブ UI のグループ表示を**両方**決める。skills CLI も同ファイルを読むため、片方専用の設定にはできない。フィールド仕様と上流ドキュメントの参照先は [docs/distribution-policy.md](./docs/distribution-policy.md) の「上流仕様の参照先」にまとめてある（公式に記述がなく実測でしか確定できない挙動も併記）。

- **plugin 名は不変の識別子とする**: `/plugin install`、`enabledPlugins`、`pluginConfigs` が参照するため、変更すると既存インストールが壊れる。表示名だけ変えたいときは `displayName` を足し、`name` は据え置く。
- **`version` は書かない**: 書くとその文字列が変わるまで利用者に更新が届かず、バンプ忘れが配信事故になる。省略すればコミット SHA 追従になる。スキルの版は frontmatter の `metadata.version`、リリースの版は `gh skill publish` のタグが担う。
- **`plugin.json` を置かない**: 置くとその `name` が全 plugin 共通の表示名になり、marketplace エントリの `description` や `version` が無視される。
- **experimental は `description` 冒頭の `(experimental)` で示す**: plugin 名に含めると stable 化のたびにリネームが必要になり、既存インストールを壊す。チャネルごとに表示元が異なるため、marketplace エントリと該当 `SKILL.md` の**両方**に書く。昇格時は両方からプレフィックスを外すだけで済む。

### plugin の廃止・改名手順

1. **非推奨を宣言する（撤去しない）**: `marketplace.json` の `description` 冒頭に `(deprecated)` と移行先を書く。plugin はカタログに残し、既存利用者がそのまま動き続けられるようにする。
2. **撤去または改名する**: `plugins` からエントリを外すと同時に、最上位の `renames` に `"<plugin名>": null` を追加する（改名時は `null` の代わりに新しい名前を書く）。黙って消すと利用者は `plugin-not-found` エラーになる。

`renames` は**追記のみ**とする。移行が終わったと思っても古いエントリを消さない（Claude Code はチェーンを辿るため、再改名時も書き足す）。編集後は `claude plugin validate .` で循環と終端を検証する。
