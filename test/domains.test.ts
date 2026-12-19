import { describe, expect, it } from "vitest";
import { categoriesOf, dailySumKeys, metricsSchemas, sumDailyTotals, validateEntryMetrics } from "../src/domains";
import { assertSupportedSchema, type JsonSchema } from "../src/lib/json-schema";
import { decodeCursor, encodeCursor } from "../src/lib/cursor";
import { addDays, localDate, msToIso, parseClientDateTime, parseRangeBound, startOfLocalDayMs } from "../src/lib/time";
import { domainSkills } from "../src/skills";

describe("業種別 metrics スキーマ（docs/detailed-design.md 4.3）", () => {
  it("業種ごとのカテゴリ", () => {
    expect(categoriesOf("fitness").sort()).toEqual(["body", "condition", "exercise", "meal"]);
    expect(categoriesOf("english").sort()).toEqual(["condition", "study"]);
    expect(categoriesOf("beauty_esthetic").sort()).toEqual(["condition", "homecare", "skin"]);
  });

  it("★（x-daily-sum）の項目", () => {
    expect(dailySumKeys("fitness")).toEqual(["kcal", "protein_g", "fat_g", "carb_g", "duration_min"]);
    expect(dailySumKeys("english")).toEqual(["study_min", "words_learned"]);
    expect(dailySumKeys("beauty_esthetic")).toEqual([]);
  });

  it("業種層SKILLの「記録の付け方」がスキーマの項目をすべて挙げている", () => {
    for (const [domain, categories] of Object.entries(metricsSchemas)) {
      const text = domainSkills[domain as keyof typeof domainSkills].text;
      for (const [category, schema] of Object.entries(categories)) {
        expect(text, `${domain}: ${category}`).toContain(`\`${category}\``);
        for (const key of Object.keys(schema.properties ?? {})) {
          expect(text, `${domain}.${category}: ${key}`).toContain(`\`${key}\``);
        }
      }
    }
  });

  it("正しい metrics は通る", () => {
    expect(
      validateEntryMetrics(
        "fitness",
        "exercise",
        { exercises: [{ name: "スクワット", sets: 3, reps: 10, weight_kg: 40.5 }], duration_min: 45 },
        "entries[0]",
      ),
    ).toEqual([]);
    expect(validateEntryMetrics("fitness", "meal", undefined, "entries[0]")).toEqual([]);
  });

  it("範囲外・定義外・整数違反・他業種のカテゴリを拒否する", () => {
    const paths = (domain: "fitness" | "beauty_esthetic", category: string, metrics: unknown) =>
      validateEntryMetrics(domain, category, metrics, "entries[0]").map((i) => i.path);
    expect(paths("fitness", "meal", { kcal: 6000 })).toEqual(["entries[0].metrics.kcal"]);
    expect(paths("fitness", "meal", { sugar_g: 10 })).toEqual(["entries[0].metrics.sugar_g"]);
    expect(paths("fitness", "condition", { pain_level: 3.5 })).toEqual(["entries[0].metrics.pain_level"]);
    expect(paths("fitness", "exercise", { exercises: [{ sets: 3 }] })).toEqual(["entries[0].metrics.exercises[0].name"]);
    expect(paths("fitness", "meal", { meal_type: "brunch" })).toEqual(["entries[0].metrics.meal_type"]);
    expect(paths("fitness", "study", {})).toEqual(["entries[0].category"]);
    expect(paths("beauty_esthetic", "skin", { moisture_self: 6 })).toEqual(["entries[0].metrics.moisture_self"]);
  });

  it("日合計は★項目だけを足し、ない項目は 0", () => {
    expect(
      sumDailyTotals("fitness", [{ kcal: 650.1, protein_g: 30 }, { kcal: 600.2, weight_kg: 60 }, null, { duration_min: 30 }]),
    ).toEqual({ kcal: 1250.3, protein_g: 30, fat_g: 0, carb_g: 0, duration_min: 30 });
  });

  it("対応していないキーワードを含むスキーマは読み込み時に失敗する", () => {
    expect(() => assertSupportedSchema({ type: "string", pattern: "^a" } as JsonSchema)).toThrow(/pattern/);
    expect(() => assertSupportedSchema({ type: "object", additionalProperties: true })).toThrow();
  });
});

describe("日時（docs/detailed-design.md 1章）", () => {
  const tz = "Asia/Tokyo";

  it("タイムゾーンなしはワークスペースの時刻、ありはその時刻として UTC にする", () => {
    expect(msToIso(parseClientDateTime("2026-12-19T09:00", tz)!)).toBe("2026-12-19T00:00:00Z");
    expect(msToIso(parseClientDateTime("2026-12-19T09:00:00+09:00", tz)!)).toBe("2026-12-19T00:00:00Z");
    expect(msToIso(parseClientDateTime("2026-12-19T09:00:00Z", tz)!)).toBe("2026-12-19T09:00:00Z");
  });

  it("日付だけ・存在しない日時は null", () => {
    expect(parseClientDateTime("2026-12-19", tz)).toBeNull();
    expect(parseClientDateTime("2026-02-30T10:00", tz)).toBeNull();
    expect(parseClientDateTime("きのうの夜", tz)).toBeNull();
  });

  it("「今日」の始まりはワークスペースのタイムゾーンで決まる", () => {
    expect(localDate(Date.parse("2026-12-18T15:00:00Z"), tz)).toBe("2026-12-19");
    expect(localDate(Date.parse("2026-12-18T14:59:59Z"), tz)).toBe("2026-12-18");
    expect(msToIso(startOfLocalDayMs("2026-12-19", tz))).toBe("2026-12-18T15:00:00Z");
    expect(addDays("2026-12-01", -6)).toBe("2026-11-25");
    // 夏時間のある地域でも日の境目がずれない
    expect(msToIso(startOfLocalDayMs("2026-03-08", "America/New_York"))).toBe("2026-03-08T05:00:00Z");
  });
});

describe("期間の指定とカーソル（docs/detailed-design.md 4.1・4.5）", () => {
  const tz = "Asia/Tokyo";
  const bound = (v: string, edge: "start" | "end") => {
    const r = parseRangeBound(v, tz, edge);
    return r === null ? null : msToIso(r);
  };

  it("日付はその日全体、日時はその秒まで含む（end は含まない境界で返す）", () => {
    expect(bound("2026-12-02", "start")).toBe("2026-12-01T15:00:00Z");
    expect(bound("2026-12-02", "end")).toBe("2026-12-02T15:00:00Z");
    expect(bound("2026-12-02T12:00", "start")).toBe("2026-12-02T03:00:00Z");
    expect(bound("2026-12-02T12:00", "end")).toBe("2026-12-02T03:00:01Z");
    expect(bound("2026-02-30", "start")).toBeNull();
    expect(bound("先週", "start")).toBeNull();
  });

  it("カーソルは往復でき、壊れたものは null", () => {
    const c = encodeCursor(["2026-12-19T00:00:00Z", "id-日本"]);
    expect(c).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeCursor(c, 2)).toEqual(["2026-12-19T00:00:00Z", "id-日本"]);
    expect(decodeCursor(c, 3)).toBeNull();
    expect(decodeCursor("not-a-cursor", 2)).toBeNull();
  });
});
