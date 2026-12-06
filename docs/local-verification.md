# マージ前のローカル実機検証

互換チャネル（Vercel `skills`・`apm`・Claude Code plugin）はいずれもデフォルトブランチを追従するため、**`main` へのマージが実質の公開**になる。壊れた状態を配らないよう、配布物の実機確認はブランチのまま済ませる。

実際のコマンド実行と隔離・後片付けの正本レシピは、リポジトリ固有の検証スキル [.agents/skills/verify/SKILL.md](../.agents/skills/verify/SKILL.md) と補助スクリプト [.agents/skills/verify/scripts/verify.sh](../.agents/skills/verify/scripts/verify.sh) に集約している。日常の変更検証は `1natsu-verify` がこれらを優先発見して実行し、仕様変更への追従保守は `/1natsu-maintain-verify` が担う。

## 2 段階検証の方針

実機確認は次の 2 段階に分けて行う。

1. **push 前（ローカルパス検証）**: 静的検査を通したうえで、ローカルパスを直接読ませて未コミット変更を含む配布構造と表示を確認する。対象は Vercel `skills`（`--list` と `-p` 配置）および Claude Code plugin（隔離 `CLAUDE_CONFIG_DIR` での導入・`details` 確認）である。
2. **push 後（`#<ref>` リモート取得検証）**: ブランチを `origin` へ push した状態で `#<branch>` を指定し、GitHub 経由の取得経路を 3 チャネル（Vercel `skills`・Claude Code plugin・`apm`）で再現する。スラッシュを含むブランチ名もそのまま渡せる。

## 運用上の注意点と非汚染ルール

クローン直後や新しいワークツリーでは、先に [開発環境のセットアップ](../README.md#development-setup) を済ませる。実機検証を安全に回すため、次の制約を必ず守る。

- **`mktemp -d` は `$TMPDIR` テンプレートを明示する**: 引数なしで呼ぶと `/var/folders/...` 側が使われ、サンドボックス下のエージェントが `Operation not permitted` で失敗する。必ず `mktemp -d "${TMPDIR:-/tmp}/..."` の形で指定する。
- **グローバル領域を汚さない**: Vercel `skills` には `-g` を付けず `-p` を使い、Claude Code plugin は必ず `CLAUDE_CONFIG_DIR` を使い捨てディレクトリへ切り替える。
- **`apm` は使い捨てディレクトリだけで実行する**: `apm` は cwd に `apm_modules/` を作り、`.gitignore` を自動編集するため、リポジトリ内で走らせると作業ツリーが汚れる。また、新規ディレクトリには `.claude/` 等が無いため、検証時は `--target claude` を明示する。
- **サンドボックス外実行は最小限にする**: ローカルパスからの `claude plugin install` はリポジトリ全体を `scandir` するため、`.entire/` 等で `EPERM` になる環境ではそのコマンドだけをサンドボックス外で実行する。`gh skill publish --dry-run .` やリモート通信が必要な手順も同様に最小単位で切り出す。
- **証跡と作業一時ディレクトリを分離する**: 作業用一時ディレクトリと隔離 `CLAUDE_CONFIG_DIR` は失敗時を含めすべて削除し、ログなどの証跡（既定 `${TMPDIR:-/tmp}/agent-skills-verify-evidence/`）だけを残す。
