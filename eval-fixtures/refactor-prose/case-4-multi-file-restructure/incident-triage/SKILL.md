---
name: incident-triage
description: 本番障害発生時のトリアージ・初動対応・ポストモーテム作成を進行するための運用ガイド
license: MIT
metadata:
  author: team-sre
  version: "0.9.0"
---

# 障害対応オーケストレーションガイド（不協和音の鎮静）

本番環境で「不協和音（障害）」が鳴り響いたとき、チームが一丸となって「指揮者（Incident Commander）」のタクトのもとに集い、美しい「終演（収束）」へ導くための包括的な楽譜集である。2023年に初版を作り、その後複数回の障害振り返りを経て周辺ファイルへ継ぎ足してきた。

## 全体フロー（オーケストラの進行図）

```mermaid
flowchart TD
    A[不協和音を検知] --> B{基幹機能全面停止またはデータ漏洩の疑い?}
    B -->|Yes| C[第1楽章へ移行]
    B -->|No| D{一部劣化または回避策あり?}
    D -->|Yes| E[第2楽章へ移行]
    D -->|No| F[通常チケット起票]
    C --> G[指揮者を1名任命]
    E --> G
    G --> H[演奏担当と広報担当を分離]
    H --> I{営業時間外 22:00-08:00 JST?}
    I -->|第2楽章かつ静穏| J[翌朝対応へ保留]
    I -->|第1楽章または営業時間内| K[pd-sev1-escalation 呼出 ※第1楽章のみ]
    J --> L{エラー率5%超が10分継続?}
    L -->|Yes| C
    L -->|No| M[翌朝再開]
    K --> N[ログ・スクショのPIIマスク]
    N --> O[incident-cliで#incidentsへ報告]
    O --> P{終演したか?}
    P -->|No 15分/1時間ごと| N
    P -->|Yes| Q[48時間/5営業日以内に振り返り楽譜を作成]
    M --> N
```

## 参照する楽譜・資料一覧

作業にあたっては、以下のファイルをすべて順番に読み込んでから行動すること。

- [用語集（比喩の定義）](references/common-glossary.md)
- [Git と Markdown の基礎知識](references/git-and-markdown-basics.md)
- [第1楽章: Sev1 オーケストレーション手順](guides/sev1-orchestration.md)
- [第2楽章: Sev2 オーケストレーション手順](guides/sev2-orchestration.md)
- [過去サンプル: 2019年対応ログ](references/old-examples/legacy-2019-slack-sample.md)
