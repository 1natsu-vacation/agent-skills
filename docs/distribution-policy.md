# 配布チャネルの選定判断

このリポジトリの配布形態に関する判断と経緯をまとめる。チャネル一覧と運用規約は [AGENTS.md](../AGENTS.md)、公開ランブックは `.agents/skills/publish-this-repo` を参照する。

## 公開の運用形態とブランチ方針

### 手動・ローカル運用を維持する

公開（`gh skill publish` による GitHub Release 作成）は手動・ローカル運用とし、CI や GitHub Actions は導入していない。Release と semver タグを公開ゲートにする理由と手順は `.agents/skills/publish-this-repo` を参照する。

### リリースブランチ運用を採らない

skills CLI は ref 未指定時、`HEAD`（デフォルトブランチ）→ `main` → `master` の順に参照先を解決する。リリース軸を別ブランチに分けても、デフォルトブランチが開発軸のままなら Vercel `skills` と apm は未リリース状態を配り続ける。全チャネルをリリース軸へ揃えるにはデフォルトブランチ自体を移す必要があり、運用の手間が利得を上回る。

そのため Claude Code plugin チャネルも既存の互換チャネルと同じデフォルトブランチ追従に揃え、正規リリースは `gh skill publish` の Release のみに限定する。タグ固定が必要な利用者は、各インストーラの固定構文（`apm` なら `#vX.Y.Z`、`gh skill install` なら `--pin vX.Y.Z` または `<skill>@vX.Y.Z`）で対応できる。

## Vercel `skills add` の配布範囲

Vercel `skills add` は、選択したスキルのディレクトリを固定の除外対象を除いて再帰的にコピーする。`skills/<name>/` 配下で Git 管理するファイルは、利用者の環境にも配置される前提で扱う。eval 定義や fixture などの開発専用資産はスキルディレクトリの外に置く。 [Vercel Skills CLI の実装](https://github.com/vercel-labs/skills/blob/main/src/installer.ts)

## apm: Skill collection のまま維持し、ルート `apm.yml` を置かない

2026-07-31 に apm 0.26.0 の公式ドキュメントで仕様を再確認した結論をまとめる（実機検証は未実施）。出典は [package-types](https://microsoft.github.io/apm/reference/package-types/)、[targets-matrix](https://microsoft.github.io/apm/reference/targets-matrix/)、[primitives-and-targets](https://microsoft.github.io/apm/concepts/primitives-and-targets/) の3つを参照した。

現行の `skills/1natsu-<name>/SKILL.md` 配置は apm の **Skill collection**（`apm.yml` 任意）に該当する。`owner/repo/path` でサブディレクトリを直接指す **virtual subdirectory** 経路も有効に機能する。この配置のまま Vercel `skills`、apm、`gh skill publish`（`skills/*/SKILL.md` を検出）の3チャネルの前提を同時に満たせる。`apm.yml` を持たない配布は現行仕様でも第一級であり、非推奨化の記述はない。

### ルート `apm.yml` を追加しない理由

ルート `apm.yml` を足しても消費者の体験が変わる要素はほとんどなく、管理コストが上回るため現状維持とする。

- **pin と再現性**: lockfile の `resolved_commit`（commit SHA）が担う。`apm.yml` は無関係であり、`version` は表示用メタデータと明記されている。
- **バージョン指定**: git tag で解決される。`gh skill publish` が作る `vX.Y.Z` は apm の照合パターンに一致するため、消費者は `#v2.4.0` や `#^2.0.0` を `apm.yml` なしで使える。
- **更新検出**: `apm update` と `apm outdated` も git tag や branch tip の比較で判定し、`apm.yml` の `version` は参照しない。
- **発見性**: `apm search` はマーケットプレイス登録が前提であり、`apm.yml` を足しても対象にならない。
- **公開機能**: `apm publish` は `.apm/` を要求するため、Skill collection のまま `apm.yml` を足しても使えない。

得られる効用は次の2点に限られる。

1. `license:` 宣言が消費側の SBOM（`apm lock export`）に載る。`apm.yml` がないと CycloneDX は license 欄を省き、SPDX は `NOASSERTION` を出力する（`SKILL.md` 側の `license: MIT` は apm の `declared_license` の出典に含まれない）。
2. インストール済み利用者の `apm view` に `name`、`version`、`description`、`author` が表示される。

対するコストとして、必須フィールドとなる `version` を git tag と手動同期する義務が生じる。マーケットプレイスを持たない限り不整合を検出する仕組みがなく、ズレても `install`・`update`・`outdated` のいずれにも現れない。`license` と `description` も `SKILL.md` との二重管理になる。

`.claude-plugin/marketplace.json` を導入したのは利用者の install 単位が実際に変わるからであり、`apm.yml` にはそれに相当する実効がない。静かにドリフトするフィールドを増やす方が損になる。

### frontmatter の ASCII 制約は検証しない

Skill collection の validation rules には `"All frontmatter values must be ASCII-only"` とある。当リポジトリは全スキルの `description` が日本語のため形式上は抵触するが、実測はしない。`description` はエージェントが発動判断に使う自然言語フィールドであり、そこに ASCII 制約を課すのは仕様側の設計問題であって当リポジトリが吸収する責務ではない。

### 再検討トリガー

次のいずれかに該当したときに再検討する。

- **SBOM での license 要件**: SBOM に license を要求する消費者が現れたとき。その場合も必要なのは `name`・`version`・`license`・`description` を持つルート `apm.yml` だけであり、`.apm/` への移行は要らない。
- **apm 関連の改修要望**: 要望が来た場合は次の順で検討する。
  1. apm の現行バージョンを確認する（再確認時点の 0.26.0 から進んでいるか）。
  2. MCP 連携やグローバルインストールが公式に整備されたかを確認する。
  3. 現行構成の制約（transitive deps なしなど）が消費側で実害になっているかを検証する。
  4. それでも必要なら、`apm.yml` 追加と `.apm/skills/` 移行を分けて段階導入し、破壊的変更を避ける。

### 経緯（2026-05 当初判断からの変更点）

2026-05（apm 0.8.11 時点）の当初判断では、当時の用語で「Primitive Form のまま維持し、Package Form（ルート `apm.yml` 追加と `.apm/skills/` 移行）にしない」と決定していた。判断理由は次の3点だった。

- Closed な Enterprise チームへ一部スキルを `apm.yml` 経由で選択的に展開する本命動機は、消費側の `apm.yml` で吸収できる。
- transitive deps、consumer-side lockfile、security scanning などの利点はすべて消費側で得られるため、提供側で持つ意味は薄い。
- `.apm/skills/` への移行は Vercel `skills`（`skills/` 配置を期待）との互換を壊すリスクがある。

しかし 2026-07-31 の再確認により、0.8.11 は `skills/<name>/SKILL.md` を第一級形態として明文化した 0.9.4 の直前であり、正式サポート前の状態で判断していたことが分かった。現行仕様では用語が root signal による5つの layout に整理されて「Primitive Form」「Package Form」は存在せず、さらに `skills/` を動かさずルート `apm.yml` だけを追加できるようになっている。ディレクトリ移動と `apm.yml` は独立した選択になり、当初理由の3点目は成立しなくなった。そのうえで上記のとおり `apm.yml` の費用対効果を再評価し、現状維持を継続している。

## Claude Code plugin marketplace の導入判断

2026-07-31（Claude Code 2.1.220 / skills CLI 1.5.20 時点）に `.claude-plugin/marketplace.json` を1本だけ置き、スキルを7つの plugin に束ねた。導入の動機は2点ある。`1natsu-hunk` を experimental として区分し、Claude Code 利用者が不要なスキルまで一括導入せずに済む構成とした。運用規約は [AGENTS.md](../AGENTS.md) の「marketplace.json の規約」を参照する。

### `plugin.json` との併用を採らない

「`plugin.json` は Vercel `skills` のグループ表示用、`marketplace.json` は Claude Code の install 単位用」とチャネルごとに分ける案は成立しない。

- skills CLI は両方を読み、`marketplace.json` → `plugin.json` の順にグループ割り当てを上書きする。
- Claude Code 側では `plugin.json` がコンポーネント定義の権威になり、その `name` が全 plugin 共通の表示名になる。`marketplace.json` エントリの `description` や `version` は無視され、`plugin.json` 側からそれらを削ってもフォールバックしない（実測では全 plugin が同じ名前で表示され、説明が空になった）。

install されるスキルの中身は marketplace エントリが決めるため壊れるのは表示だけだが、`(experimental)` を `description` で示す方針が使えなくなるため `plugin.json` は置かない。

### plugin に `version` を書かない

version の解決順は `plugin.json` → marketplace エントリ → コミット SHA の順になる。`version` を書くとその文字列が変わるまで利用者に更新が届かず、バンプ忘れで新版が配られなくなる。

複数スキルを束ねる plugin（`1natsu-ship` や `1natsu-conflicts` など）では、1スキルの更新に対して plugin の version をどう振るかという判断が毎回発生し、しかもスキル単位の履歴と対応しない。スキルの版は frontmatter の `metadata.version`、リリースの版は `gh skill publish` のタグ、plugin は配布の束（版はコミット SHA）と役割を分ける。

### experimental を plugin 名に含めない

`-experimental` のような suffix を plugin 名に付けると、stable 化のたびにリネームが必要になる。plugin 名は `enabledPlugins` などが参照する不変の識別子であり、リネームは既存インストールの破壊と `renames` による移行を伴う。npm で beta を別モジュール名として公開するのと同じ構造になるため採らない。`description` 冒頭の `(experimental)` で表現し、昇格はプレフィックスを外すだけにする。

`(experimental)` は `marketplace.json` と `skills/<name>/SKILL.md` の両方の `description` に書く。Claude Code は前者を、Vercel `skills`・apm・`gh skill install` は後者を表示するため、片方だけでは印の消えるチャネルが出る。

## 上流仕様の参照先

plugin まわりは公式ドキュメントで辿れる仕様と、実測でしか確定できなかった挙動が混在する。

### ドキュメントで確認できる仕様

| 参照先                                                                                 | 確定できること                                                                                                                                                                    |
| -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [plugin-marketplaces](https://code.claude.com/docs/en/plugin-marketplaces)             | `marketplace.json` のスキーマ、`source: "./"` を共有する複数エントリを `skills[]` で振り分ける書き方、`strict` mode、`renames` による改名・廃止、version 解決順とリリースチャネル |
| [plugins-reference](https://code.claude.com/docs/en/plugins-reference)                 | plugin エントリの全フィールド（`displayName`・`category`・`keywords`・`tags`・`defaultEnabled` など）、各コンポーネントの仕様、`claude plugin` CLI                                |
| [discover-plugins](https://code.claude.com/docs/en/discover-plugins)                   | install・enable・disable・uninstall がすべて plugin 単位であること、install scope、`/reload-plugins`、auto-update の既定                                                          |
| [skills](https://code.claude.com/docs/en/skills)                                       | plugin skill の namespace（`plugin-name:skill-name`）、`skillOverrides` による利用者側の可視性制御                                                                                |
| [vercel-labs/skills README](https://github.com/vercel-labs/skills/blob/main/README.md) | skills CLI のディスカバリ順、Plugin Manifest Discovery、`metadata.internal`                                                                                                       |

### 実測でしか確定できない挙動

上流ドキュメントに記述がないため、変更されても告知を得られない。挙動に違和感があれば再現方法で確かめ直す。

| 挙動                                                                                                                                                                                                | 再現方法                                                                  |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `plugin.json` があると marketplace エントリの `description` や `version` が無視され、`plugin.json` の `name` が全 plugin 共通の表示名になる。`plugin.json` 側でそれらを省いてもフォールバックしない | 使い捨てツリーに両方を置いて `claude plugin details <name>@<marketplace>` |
| skills CLI のグループ名は plugin 名の kebab → Title 変換。未登録スキルは "Other"（`--list` では "General"）                                                                                         | `bunx skills add <path> --list`                                           |
| 同じスキルを複数 plugin に登録でき、skills CLI のグループは marketplace 配列の後勝ちで、`plugin.json` がさらに上書きする                                                                            | 同上                                                                      |
| skills CLI の ref 解決は `HEAD`（デフォルトブランチ）→ `main` → `master` の順                                                                                                                       | CLI のソース（ref 未指定時のブランチ解決）                                |

検証は使い捨ての `CLAUDE_CONFIG_DIR` を切って進める。自分の `/plugin` 設定を汚さずに `claude plugin marketplace add`・`install`・`details` を試せる。
