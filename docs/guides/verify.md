# プロジェクト固有の検証スキルを作る・使う・保つ

`1natsu-ship` プラグインに含まれる verify 系 3 スキルは、リポジトリごとに異なる起動方法・操作経路・証跡の取り方をプロジェクト固有のスキルとして定着させ、変更のたびに実動作で裏を取るための仕組みです。

## 3 スキルの使い分け

| スキル                                                                 | 起動ポリシー | 役割                                                                                                                           |
| ---------------------------------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| [1natsu-create-verify](../../skills/1natsu-create-verify/SKILL.md)     | 明示起動のみ | リポジトリの実表面を調査し、`.agents/skills/verify/`（複数アプリは `verify-<app>/`）を生成して通し実行・破壊テストまで済ませる |
| [1natsu-verify](../../skills/1natsu-verify/SKILL.md)                   | 自動発動可   | ローカル verify スキルを最優先で検出し、安い検査から重い検査へ実行して現 `HEAD` に紐づく生出力・証跡で完了判定する             |
| [1natsu-maintain-verify](../../skills/1natsu-maintain-verify/SKILL.md) | 明示起動のみ | 既存の verify スキルをソース照合とライブ実行で監査し、プロダクトコードに触れず検証スキルだけを最新状態に保つ                   |

## 基本の運用サイクル

1. **初回に作る（`/1natsu-create-verify`）**: Launch / Doctor / Drive / Evidence / Cleanup / Targets / Sync commit の 7 契約を揃えた検証スキルを作る。小規模 CLI は単一 `SKILL.md` 型、複数機能を持つ Web UI や複合アプリは `features/*.md` 分割型を選ぶ。
2. **日々の変更で確かめる（`1natsu-verify`）**: まずローカルの verify スキルを探し、lint・型・単体テストなどの安い検査を通してから実機駆動へ進む。テストのスキップや運任せの再試行は行わず、同一失敗が 3 回続いたら止まって報告する。
3. **機能変更後に保守する（`/1natsu-maintain-verify`）**: ソース照合に加えて実機で全ターゲットを動かし、`doc drift`・`harness gap`・`product gap` を切り分ける。`product gap` は勝手に直さず報告する。

```text
/1natsu-create-verify このリポジトリの CLI と Web UI を検証できる verify スキルを作って。
```

```text
直前の変更を検証して、問題なければ完了報告をまとめて。
```

```text
/1natsu-maintain-verify .agents/skills/verify/ の内容を最新の実装に合わせて監査・保守して。
```

plugin として導入した場合は名前空間付きで `/1natsu-ship:1natsu-create-verify` や `/1natsu-ship:1natsu-maintain-verify` として起動します。

## `playground/` を使った安全な実機ドッグフーディング

このリポジトリ直下の `playground/` には、外部依存ゼロ（`node:*` 標準のみ、Node / Bun 両対応）で CLI・Web UI・HTTP API を備えたミニアプリ（Notebox）を置いています。自分のプロジェクトへ導入する前やスキル改修時の実機確認は、必ず `$TMPDIR` へコピーして使い捨ての Git リポジトリで試します。

### 1. 使い捨てリポジトリを用意する

```bash
D=$(mktemp -d "${TMPDIR:-/tmp}/verify-dogfood.XXXXXX") &&
  cp -R playground/. "$D/" &&
  cd "$D" &&
  git init -q --initial-branch=main &&
  git config user.email "dogfood@example.invalid" &&
  git config user.name "Dogfood" &&
  git add . &&
  git commit -q -m "chore: seed playground"
```

### 2. 3 スキルのサイクルを試す

作業ディレクトリ `$D` でエージェントを起動し、次の順で試します。

1. **`/1natsu-create-verify`**: 単一 `SKILL.md` 型（CLI 中心）または `features/` 分割型（CLI・Web UI・HTTP API）で `.agents/skills/verify/` を生成する。通し実行・Cleanup 後の証跡残存・破壊テストを確認してコミットする。
2. **`1natsu-verify`**: 適当な変更を加えたうえで検証を依頼し、単体テスト（安い検査）のあとに `.agents/skills/verify/` の実機駆動が走ること、現 `HEAD` SHA と生出力・証跡パスが報告されることを確認する。
3. **`/1natsu-maintain-verify`**:
   - **doc drift / harness gap の確認**: アプリ側のフォームラベルや API 項目を変更してコミットし、`/1natsu-maintain-verify` がプロダクトコードに触れず検証スキルだけを修正・再証明して `changed` を返すことを確認する。
   - **product gap の確認**: アプリ側のハンドラへ意図的に不具合を仕込んでコミットし、`/1natsu-maintain-verify` がプロダクトコードを編集せず `blocked` 判定と `product gap` として報告することを確認する。

### 3. 後片付け

```bash
rm -rf "$D"
```
