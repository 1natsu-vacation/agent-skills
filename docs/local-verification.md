# マージ前のローカル実機検証

互換チャネル（Vercel `skills`・apm・Claude Code plugin）はいずれもデフォルトブランチを追従するため、**`main` へのマージが実質の公開**になる。壊れた状態を配らないよう、配布物の動作確認はブランチのまま済ませる。

実機確認は2段階に分ける。**push 前**はローカルパスを直接読ませて未コミットの変更まで確認し、**push 後**は `#<ref>` でブランチを取得させて GitHub 経由の経路まで再現する。

クローン直後や新しいワークツリーでは、先に [開発環境のセットアップ](../README.md#development-setup) を済ませる。

## 準備: 使い捨てディレクトリの作成

静的検証と Vercel `skills` の一覧確認（`bunx skills add . --list`）はリポジトリルートで実行する。実際にファイルを配置するインストール確認はすべて使い捨てディレクトリで行う。`mktemp -d` を引数なしで呼ぶと `$TMPDIR` ではなく `/var/folders/...` 側を使うため、サンドボックス下のエージェントが実行すると `Operation not permitted` で落ちる。必ずテンプレートを明示する。

```bash
D=$(mktemp -d "$TMPDIR/verify.XXXXXX")
```

## 静的検証

実機確認の前に、スキーマと仕様違反を静的検証で弾く。

```bash
bun run check                  # 構造・整合性検証（marketplace.json と skills/ の対応を含む）＋自然言語 Lint
gh skill publish --dry-run .   # Agent Skills 仕様（name とディレクトリの一致、必須 frontmatter など）
claude plugin validate .       # marketplace.json のスキーマ、renames の循環・終端
```

`gh skill publish --dry-run .` と `claude plugin validate .` の2つは `.claude-plugin/marketplace.json` と `skills/` の**対応**を見ない。`bun` が使えない環境で登録漏れを確認するコマンドは `.agents/skills/publish-this-repo` の「配布マニフェストと整合性を検証する」を参照する。

## push 前: ローカルパスでの確認

### Vercel `skills`（一覧確認）

```bash
bunx skills add . --list
```

インストールせずに plugin のグループ分け・スキル名・description を表示する。`.claude-plugin/marketplace.json` を編集したら最初にこれを見る。Internal skill（`metadata.internal: true`）が隠れていることもここで確かめられる。

### Vercel `skills`（配置確認）

```bash
D=$(mktemp -d "$TMPDIR/skills-verify.XXXXXX")
cd "$D" && bunx skills add /path/to/agent-skills -p -y --skill 1natsu-hunk
find "$D" -maxdepth 4
```

`-p`（プロジェクトスコープ）を付けることで cwd 配下のみに書き込まれる。実体は `.agents/skills/<name>/` に置かれ、`.claude/skills/<name>` はそこへの symlink になる。`skills-lock.json` も cwd に作られる。

**`-g` は付けない。** グローバルスコープは自分の `~/.claude/skills/` を書き換えるため、検証には使わない。

### Claude Code plugin

`CLAUDE_CONFIG_DIR` を使い捨てディレクトリに切り替えると、自分の `/plugin` 設定を汚さずにインストールまで試せる。

```bash
CFG=$(mktemp -d "$TMPDIR/cfg.XXXXXX")
CLAUDE_CONFIG_DIR=$CFG claude plugin marketplace add /path/to/agent-skills
CLAUDE_CONFIG_DIR=$CFG claude plugin install 1natsu-hunk@1natsu --scope user
CLAUDE_CONFIG_DIR=$CFG claude plugin details 1natsu-hunk@1natsu
```

`details` では、**その plugin に入るスキルが意図どおりか**（束の切り方）と、**description が正しく表示されるか**（`(experimental)` プレフィックスが出るか）の2点を確認する。

実行時は次の3点に注意する。

- `CLAUDE_CONFIG_DIR` を切り替えないと、検証用の marketplace とプラグインが自分の user settings に登録されたまま残る。
- `marketplace add` にはリポジトリルートを渡す。`@` の右に書く marketplace 名には、リポジトリ名ではなく `marketplace.json` の `name`（このリポジトリでは `1natsu`）を使う。
- ローカルパスからの `install` はリポジトリ全体を `scandir` する。エージェントのサンドボックスが読めないパス（`.entire/` など）があると `EPERM: operation not permitted` で失敗するため、その1コマンドだけサンドボックス外で実行する。

## push 後: `#<ref>` でのブランチ取得確認

3チャネルとも ref 指定に対応しており、スラッシュを含むブランチ名（`feat/xxx`）もそのまま渡せる。

```bash
# Vercel skills
bunx skills add "1natsu-vacation/agent-skills#<branch>" --list

# Claude Code plugin（owner/repo 短縮形ではなく git URL 形式で渡す）
CFG=$(mktemp -d "$TMPDIR/cfg.XXXXXX")
CLAUDE_CONFIG_DIR=$CFG claude plugin marketplace add "https://github.com/1natsu-vacation/agent-skills.git#<branch>"
CLAUDE_CONFIG_DIR=$CFG claude plugin install 1natsu-hunk@1natsu --scope user

# apm
D=$(mktemp -d "$TMPDIR/apm-verify.XXXXXX")
cd "$D" && apm install "1natsu-vacation/agent-skills#<branch>" --skill 1natsu-hunk --target claude
```

**apm は必ず使い捨てディレクトリで実行する。** cwd に `apm_modules/` を作り、`.gitignore` へその行を自動追記するため、リポジトリ内で走らせると作業ツリーが汚れる。

`--target` は検証時だけ必要になる。apm は cwd の `.claude/` や `.agents/` から対象エージェントを自動検出するため、それらが無い新規ディレクトリでは明示しないと中断する。実プロジェクトへのインストールでは通常指定しなくてよい。

## 後片付け

push 前・push 後の各手順で作成した使い捨てディレクトリと `CLAUDE_CONFIG_DIR` をすべて削除する。同じ変数名（`D` や `CFG`）を再代入した場合は、上書き前に削除するか別名で保持して取りこぼさないようにする。Claude Code 側のキャッシュも `$CFG` 配下に置かれるため、ディレクトリごと消せば何も残らない。
