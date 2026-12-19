---
version: english-0.2.0
---
# 業種層SKILL：パーソナル英会話（english）【下書き：運営者が本文を作成する】

<!-- 本文は4,000文字以内（test/skills.test.ts で検査）。docs/basic-design.md 6.2・6.4 参照。 -->

## 記録の付け方
<!-- 項目は schemas/metrics/*.json と一致させる（docs/detailed-design.md 4.3） -->
- `study`（学習）: `study_min`（分）、`activity`（vocabulary / grammar / listening / speaking / reading / writing / shadowing / other）、`words_learned`（覚えた単語数）
- `condition`（体調）: `body_parts`（部位の配列・10件まで）、`pain_level`（0〜10の整数）、`symptoms`（症状の配列・10件まで）
- `metrics` の項目はすべて任意です。わからない値は推測で埋めず、省いてください。表にない項目は送らないでください（保存されません）。
- 1つの会話で複数の記録があれば、`entries` にまとめて送ってください（10件まで）。

## condition_level の判定基準
- normal: 問題なし
- caution: 軽い不調
- urgent: 痛み・ケガ・強い不調など、担当事業者への連絡や受診が必要
- TODO: 業種固有の具体例
