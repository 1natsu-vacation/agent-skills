---
name: publish-this-repo
description: agent-skills リポジトリの公開・デプロイ・リリース時に使う。「公開して」「デプロイして」「リリースして」「publish」「release」などの依頼で起動し、`gh skill publish` による GitHub Release と semver タグの作成手順を対話的にガイドする。`git push` はリポジトリ更新であって公式公開ではないため、公式リリースは必ず本スキル経由で作成する。
license: MIT
metadata:
  author: 1natsu
  version: "1.4.2"
  internal: true
---

# `gh skill publish` によるリポジトリ公開

`1natsu-vacation/agent-skills` の公式リリースを作成するランブック。

互換チャネル（Vercel `skills`・apm・Claude Code plugin）はデフォルトブランチ（`main`）を追従する。一方、正規の公開ゲートは `gh skill publish`（gh CLI v2.90.0 以上）で作成する GitHub Release と semver タグのみとする。`git push` だけでは公式リリースが作られないため、前提確認から公開後検証までを本手順で一貫して進める。

## いつ使うか

- ユーザーが「公開して」「デプロイして」「リリースして」「publish」「release」などと依頼したとき
- `1natsu-vacation/agent-skills` の利用者向け GitHub Release を新規作成するとき
- `git push` だけでは公式公開にならないことを確認・案内するとき

## 公開手順

### 1. 前提条件を確認する

次のコマンドを順に実行し、不備があれば中断してユーザーに修正を促す。

```bash
gh --version       # 2.90.0 以上であること
gh auth status     # 認証済みであること
git status         # working tree がクリーンであること
git rev-parse --abbrev-ref HEAD   # 現在ブランチが main であること
git fetch origin && git status -uno   # origin/main と同期していること
gh api repos/1natsu-vacation/agent-skills/immutable-releases --jq '.enabled'   # true であること
```

`immutable-releases` の確認が `false` を返した場合は、フローを中断して次の手順をユーザーへ案内する。

1. ブラウザで `https://github.com/1natsu-vacation/agent-skills/settings` を開く。
2. ページ下部の `Releases` セクションへスクロールする。
3. `Enable release immutability` のチェックボックスをオンにして保存する。
4. `gh api repos/1natsu-vacation/agent-skills/immutable-releases --jq '.enabled'` が `true` を返すことを再確認してから再開する。

immutability はリポジトリ単位の設定であり、有効化以降のリリースのみに自動付与される（既存リリースには遡及しない）。`gh skill publish` の CLI フラグや対話プロンプトでは制御できないため、この段階で有効化を確認しておく。

### 2. Agent Skills 仕様を dry-run 検証する

リポジトリルートで次を実行し、配布対象の全スキル（`skills/1natsu-*/SKILL.md`）が Agent Skills 仕様を満たすことを確かめる。

```bash
gh skill publish --dry-run .
```

主な検証項目は次の4点。

- スキル名が agentskills.io の命名規則に準拠している（小文字英数字とハイフン、3文字以上）
- スキル名がディレクトリ名と一致している
- 必須 frontmatter（`name`、`description`）が存在する
- `allowed-tools` が配列ではなく文字列である

失敗があればフローを中断し、該当スキルの修正をユーザーへ依頼する。メタデータ除去などは `gh skill publish --fix .` で自動修正できる場合がある。

#### 内部スキルと想定警告の扱い

Internal skill である `.agents/skills/publish-this-repo/SKILL.md` には `metadata.internal: true` を付与している。Claude Code 向け symlink（`.claude/skills/publish-this-repo`）を含め `gh skill publish` のスキャン対象外のため、検証・公開には含まれない。

dry-run や本番公開では次の2件の警告が表示されるが、当リポジトリでは想定内であり無視してよい。

```text
! .agents/skills/ contains installed skills and should be added to .gitignore to avoid publishing other authors' content
! .claude/skills/ contains installed skills and should be added to .gitignore to avoid publishing other authors' content
```

汎用ヒューリスティックが、リポジトリ管理下の Internal skill（`publish-this-repo` 本体と symlink）を他者のインストール済みスキルと誤認して出力する警告のため問題ない。両ディレクトリとも `gh skill publish` の公開スキャン対象外であり公開内容に影響しない。丸ごと `.gitignore` にすると Internal skill がリポジトリから失われるため追加しない（他者の外部スキルは `.gitignore` で個別に除外済み）。

### 3. 配布マニフェストと整合性を検証する

公開前に必ず `bun run preflight` を実行する。Bun を使えない場合や検証に失敗した場合は公開を中断する。

`bun run preflight` は `lint:skills`・`lint:code`・`lint:text`・`typecheck`・`format:check`・`test` を一括検証する。`claude` CLI が使える場合は `bun run verify static`（または `claude plugin validate .`）も実行し、失敗したら公開を中断する。

未登録スキルは Claude Code plugin チャネルに掲載されず、Vercel `skills` の UI では `"Other"` へ落ちる。該当があれば `.claude-plugin/marketplace.json` の該当 plugin の `skills[]` と [README.md](../../../README.md) の一覧に追加してから公開する。

### 4. semver を決定する

直近のリリースタグを確認し、`main` までの差分から次のバージョンを決める。

```bash
LAST_TAG=$(git describe --tags --abbrev=0 2>/dev/null || echo "")
if [ -z "$LAST_TAG" ]; then
  git log --oneline   # 初回リリース
else
  git log "$LAST_TAG"..HEAD --oneline   # 前回タグ以降
fi
```

分類基準は次の3段階とする。

- **major**（`vX.0.0`）: 既存スキルの破壊的変更（削除、`name` 変更、互換性のない `description` 変更）、plugin の `name` 変更・廃止（既存インストールに移行が必要）
- **minor**（`vX.Y.0`）: 新規スキル追加、新規 plugin 追加、既存スキルの後方互換な機能追加
- **patch**（`vX.Y.Z`）: バグ修正、ドキュメント・タイポ修正、内部リファクタ

候補バージョンをユーザーへ提示し、承認を得てから次のステップへ進む。

### 5. 本番公開する

実行環境に応じて、対話モードまたは非対話モードで公開する。immutability はステップ1で確認したリポジトリ設定（`immutable-releases.enabled: true`）により自動付与されるため、どちらのモードでも挙動に差はない。

#### 対話モード（TTY があるターミナルで実行する場合）

```bash
gh skill publish .
```

プロンプトには次のとおり応答する。

| プロンプト                                      | 推奨応答                                |
| ----------------------------------------------- | --------------------------------------- |
| ``Add `agent-skills` topic to the repository?`` | `Yes`                                   |
| `Tag strategy`                                  | `Semver`                                |
| `Version tag`                                   | ステップ4で承認された値（例: `v0.2.0`） |
| `Generate release notes automatically?`         | `Yes`                                   |

#### 非対話モード（エージェント環境や自動化で実行する場合）

ステップ4でユーザーの承認を得たタグを指定し、`GH_PROMPT_DISABLED=1` を付けて実行する。PTY を割り当てるエージェント環境では、`--tag` だけでは確認プロンプトが出て待機状態になる場合があるためである（gh v2.108.0 で確認）。

```bash
GH_PROMPT_DISABLED=1 gh skill publish --tag vX.Y.Z .
```

### 6. 公開結果を確認する

Release の作成と immutability の付与を確認する。

```bash
gh release view vX.Y.Z                                              # Release が作成されたか
gh release view vX.Y.Z --json isImmutable --jq '.isImmutable'       # true であること
```

`isImmutable` が `false` の場合は、ステップ1のリポジトリ設定確認を見直す（Release 作成より後に設定を有効化した等）。修正後に「既存リリースを immutable 化する」手順で再公開する。

## リカバリ手順

### 緊急ロールバック

公開後に不具合が判明した場合は、Release とタグを削除する。

```bash
gh release delete vX.Y.Z --cleanup-tag --yes
```

immutable release であっても削除自体はできる。ただし削除後に同バージョンを再公開すると新しい immutable インスタンスとして扱われ、タグの指すコミットが変わる場合は利用者側のキャッシュ整合に注意が要る。安全策としては別バージョン（patch bump）を切る方が望ましい。

### 既存リリースを immutable 化する

リポジトリ設定で immutability を有効化する前に作成した Release には遡及適用されない。immutable 化する場合は次の手順で再公開する。

1. ステップ1と同様にリポジトリ設定の immutability が有効か確認する（無効なら有効化する）。
2. 該当 Release とタグを削除する: `gh release delete vX.Y.Z --cleanup-tag --yes`
3. 同バージョンで再公開する: `GH_PROMPT_DISABLED=1 gh skill publish --tag vX.Y.Z .`
4. ステップ6と同様に `gh release view vX.Y.Z --json isImmutable --jq '.isImmutable'` が `true` を返すことを確認する。

## トラブルシューティング

| エラー・事象                                                        | 対処                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `skill name does not match directory name`                          | `skills/<dir>/SKILL.md` の `name:` フィールドと `<dir>` を一致させる                                                                                                                                                                                                                                                         |
| `description is required`                                           | frontmatter に `description:` を追加し、発動条件を具体的に書く                                                                                                                                                                                                                                                               |
| `allowed-tools must be a string`                                    | 配列で書いていたら `"Read, Write, Bash"` などの文字列へ変換する                                                                                                                                                                                                                                                              |
| `gh: command not found` または旧バージョン                          | `brew upgrade gh` で 2.90.0 以上へ更新する                                                                                                                                                                                                                                                                                   |
| `not authenticated`                                                 | `gh auth login` を実行する                                                                                                                                                                                                                                                                                                   |
| `immutable-releases` API が 404                                     | gh CLI または GitHub 側の機能未到達。`brew upgrade gh` 後に再試行し、解消しなければ GitHub Web UI で状態を確認する                                                                                                                                                                                                           |
| 公開後の Release が `isImmutable: false`                            | リポジトリ設定の immutability が Release 作成より後に有効化されたケース。「既存リリースを immutable 化する」手順で再公開する                                                                                                                                                                                                 |
| 利用者から「最新が反映されない」と報告された                        | (a) 最新 Release を作成済みか確認する（`gh skill install` は Release タグを取得）。(b) 利用経路が `npx skills add` / `apm install` / `/plugin` ならいずれもデフォルトブランチ追従で Release 不要のため、反映タイミングを確認する                                                                                             |
| 利用者から「Claude Code plugin を更新しても変わらない」と報告された | (a) セッション中の変更反映には `/reload-plugins` が必要。(b) third-party marketplace の auto-update は既定オフのため `/plugin marketplace update 1natsu` を案内する。(c) `marketplace.json` に `version` を書いていないか確認する（書くと SHA 追従が止まる。[AGENTS.md](../../../AGENTS.md)「marketplace.json の規約」参照） |
| `--tag` 指定でも確認プロンプトで止まる                              | PTY が割り当てられる環境では `gh` が対話確認を出す場合がある。`GH_PROMPT_DISABLED=1 gh skill publish --tag vX.Y.Z .` でプロンプトを無効化して実行する                                                                                                                                                                        |

## 参考資料

- 配布マニフェスト（`.claude-plugin/marketplace.json`）の仕様と上流ドキュメント: [docs/distribution-policy.md](../../../docs/distribution-policy.md)「上流仕様の参照先」
- `gh skill publish` reference: https://cli.github.com/manual/gh_skill_publish
- Vercel skills README（`metadata.internal` 仕様）: https://github.com/vercel-labs/skills/blob/main/README.md
- Immutable releases（GitHub Docs）: https://docs.github.com/en/code-security/concepts/supply-chain-security/immutable-releases
- Preventing changes to your releases（GitHub Docs）: https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/establish-provenance-and-integrity/preventing-changes-to-your-releases
