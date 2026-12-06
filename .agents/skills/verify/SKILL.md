---
name: verify
description: agent-skills リポジトリの変更を検証するときに使う。安価な静的・単体検査から、Vercel skills・Claude Code plugin・apm の隔離実機配布検証（push 前ローカル / push 後 #<ref>）までを証跡付き・後片付け保証で実行する。
license: MIT
metadata:
  author: 1natsu
  version: "1.0.0"
  internal: true
---

# Verify agent-skills

`agent-skills` リポジトリ向けのローカル検証スキルである（以下を実表面とする）。

- 静的検証 CLI（`bun run check`・`bun test`・`claude plugin validate .`・`gh skill publish --dry-run .`）
- 3 つの互換配布チャネル（Vercel `skills`・Claude Code plugin・`apm`）

操作レシピと制約は補助スクリプト [.agents/skills/verify/scripts/verify.sh](./scripts/verify.sh) に集約している。背景や 2 段階方針の詳細は [docs/local-verification.md](../../../docs/local-verification.md) を参照する。

## Launch

このリポジトリには常駐サーバがなく、短命の CLI 群を都度隔離実行する。実行前に次の前提と共通証跡ディレクトリを揃える。

1. 新規クローンやワークツリーでは、ルートで開発環境を復元する。

```bash
bun install --frozen-lockfile && bun run setup:skills
```

2. 連続実行の証跡を 1 か所へまとめるため、`VERIFY_EVIDENCE_DIR` を指定する。未指定時は `${TMPDIR:-/tmp}/agent-skills-verify-evidence/<timestamp>-<pid>` が自動生成される。

```bash
export VERIFY_EVIDENCE_DIR="${TMPDIR:-/tmp}/agent-skills-verify-evidence/run-$(date +%Y%m%dT%H%M%S)"
```

## Doctor

駆動前に読み取り専用チェックを実行し、前提と一時領域の健全性を確かめる。

```bash
.agents/skills/verify/scripts/verify.sh doctor
```

次をすべて満たせば `DOCTOR_STATUS=OK` で終了コード 0 になる。

- リポジトリルートに `package.json`・`.claude-plugin/marketplace.json`・`skills/`・`node_modules/` がある
- 必須 CLI（`bun`・`claude`・`gh`・`apm`）が `PATH` に存在する
- `${TMPDIR:-/tmp}` に明示テンプレートの `mktemp -d` でディレクトリを作成できる

サンドボックス内で `gh --version` や `git rev-parse` が失敗しても、`doctor` 自体は警告のみで失敗扱いにはしない。`gh-dry-run` 等でサンドボックス外実行が必要になる目安として利用する。

## Drive

安価で決定論的な検査から重い実機配布検証へ順に実行する。

1. **静的・単体検証（サンドボックス内で完結）**

```bash
.agents/skills/verify/scripts/verify.sh static
```

`bun run check`、`bun test`、`claude plugin validate .` を順に実行する。

2. **Agent Skills 仕様の dry-run 検証**

```bash
.agents/skills/verify/scripts/verify.sh gh-dry-run
```

`~/.config/gh/config.yml` を参照するため、サンドボックス内では失敗する場合がある。その場合はこのコマンドだけをサンドボックス外で実行する。

実行時、`.agents/skills/` と `.claude/skills/` に対する既知警告 2 件が出力されることもある。リポジトリ管理の Internal skill に対する汎用ヒューリスティックの誤認であり、終了コード 0 なら合格とする。

3. **push 前ローカル配布検証（Vercel `skills`）**

```bash
.agents/skills/verify/scripts/verify.sh local-skills --skill 1natsu-hunk
```

`bunx skills add . --list` で Internal skill（`publish-this-repo`・`verify`・`skill-creator`）が一覧に露出しないことを検証する。続けて使い捨てディレクトリへ `-p -a claude-code antigravity` で配置し、`.agents/skills/<skill>/SKILL.md` と `.claude/skills/<skill>` の symlink を確認する。

4. **push 前ローカル配布検証（Claude Code plugin）**

```bash
.agents/skills/verify/scripts/verify.sh local-claude --plugin 1natsu-hunk
```

隔離した `CLAUDE_CONFIG_DIR` へ `marketplace add`・`install`・`details` を実行する。`details` 出力で plugin のスキル束と `(experimental)` 等の `description` 表示を確認する。

ローカルパスからの `install` はリポジトリ全体を `scandir` するため、`.entire/` 等で `EPERM` になる環境ではサンドボックス外で実行する。

5. **push 後リモート `#<ref>` 検証（3 チャネル）**

対象ブランチを `origin` へ push した後、ブランチ名またはタグを指定して実行する。スラッシュを含むブランチ名もそのまま渡せる。ネットワークアクセスを伴うためサンドボックス外で実行する。

```bash
.agents/skills/verify/scripts/verify.sh remote <branch-or-tag> --skill 1natsu-hunk --plugin 1natsu-hunk
```

`--channel`（`all` / `skills` / `claude` / `apm`）で個別実行もできる。

## Evidence

- **保存先**: `${TMPDIR:-/tmp}/agent-skills-verify-evidence/<run-id>/`（または `VERIFY_EVIDENCE_DIR` の値）
- **記録物**:
  - `meta.txt`: 実行日時・対象ルート・`HEAD` SHA・作業ツリー状態
  - `summary.tsv`: 全ステップの `timestamp`・`subcommand`・`step`・`exit_code`・`log_file`
  - `<subcommand>__<step>.log`: 各コマンドの生の標準出力と標準エラー出力
- **証明基準**: 全ステップの終了コードが 0 で、かつ次の実測を満たすこと。
  - `local-skills`: `publish-this-repo` や `verify` が配布一覧に含まれず、`-p` 配置で canonical 本体と Claude 用 symlink が成立する
  - `local-claude`: `details` 出力に対象 plugin 名と意図したスキル・`description` が現れる
  - `remote`: `#<ref>` から 3 チャネルとも取得・配置に成功する

## Cleanup

`verify.sh` は作業用一時ディレクトリを `trap cleanup EXIT INT TERM` で必ず削除し、`VERIFY_EVIDENCE_DIR` だけを残す。

- **非汚染制約**: `bunx skills add -g` は禁止する。`claude plugin` は必ず隔離 `CLAUDE_CONFIG_DIR` を使う。`apm install` は絶対にリポジトリルートで実行しない。
- **残骸ゼロの確認**: 実行後に作業一時ディレクトリが残っていないことと、作業ツリーが汚れていないことを確かめる。

```bash
ls -d "${TMPDIR:-/tmp}"/agent-skills-verify-* 2>/dev/null || true
```

上記の一覧に `agent-skills-verify-evidence` 以外が出なければ後片付けは完了している。

## Targets

| Subcommand | 対象表面 | 前提条件 | 隔離方式 | サンドボックス注意 |
|---|---|---|---|---|
| `doctor` | 依存・CLI・一時領域 | `node_modules` 復元済み | 読み取り専用（プローブ即削除） | `gh` / `git` は警告のみ |
| `static` | `validate` / `textlint` / `test` / `marketplace` | `node_modules` 復元済み | リポジトリ内読み取り専用 | サンドボックス内で完結 |
| `gh-dry-run` | `gh skill publish --dry-run .` | `gh` CLI 2.90.0 以上 | 読み取り専用 | 要サンドボックス外（gh 設定参照） |
| `local-skills` | Vercel `skills`（`--list` / `-p` 配置） | `skills/`・`marketplace.json` | `$TMPDIR` 使い捨てディレクトリ | 初回のみキャッシュ/ネットワーク要確認 |
| `local-claude` | Claude Code plugin（ローカル） | `claude` CLI・`marketplace.json` | 隔離 `CLAUDE_CONFIG_DIR` | 要サンドボックス外（`scandir` `EPERM` 回避） |
| `remote <ref>` | Vercel `skills`・Claude plugin・`apm` | **`origin` へ `<ref>` を push 済み** | 隔離 `CLAUDE_CONFIG_DIR`・`$TMPDIR` | 要サンドボックス外（GitHub 通信） |

`remote <ref>` は対象ブランチが `origin` に push 済みであることを前提とする。未 push 状態では失敗扱いや基準緩和をせず、「push 後前提のため未検証」と明記して止める。

## Sync commit

- **Verified HEAD**: `85ae08fddea186b15f2b80625b9030d5cb3db82e`
