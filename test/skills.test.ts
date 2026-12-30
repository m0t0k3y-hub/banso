import { describe, expect, it } from "vitest";
import { attributeKeysOf, metricsSchemas, tracksCondition } from "../src/domains";
import { DOMAIN_SKILL_MAX_CHARS, type DomainType, domainSkills, parseSkill } from "../src/skills";

describe("SKILL", () => {
  it.each(Object.entries(domainSkills))("業種層 %s は %s 文字以内", (_domain, skill) => {
    expect(skill.text.length).toBeLessThanOrEqual(DOMAIN_SKILL_MAX_CHARS);
    expect(skill.version).toMatch(/\S/);
  });

  it.each(Object.keys(domainSkills) as DomainType[])("業種層 %s の記録項目はスキーマと一致し、TODO が残っていない", (domain) => {
    const { text } = domainSkills[domain];
    expect(text).not.toContain("TODO");
    if (tracksCondition(domain)) {
      for (const level of ["normal", "caution", "urgent"]) expect(text).toContain(`- ${level}:`);
      // 体調はその記録の内容だけで判定し、会話のほかの出来事を引き継がない（食事の記録が urgent になった件）
      expect(text).toContain("その記録に書く内容だけ");
    } else {
      // 体調を記録しない業種（決定37）。判定基準を残さない
      expect(text).toContain("体調・ケガ・病気は記録しません");
      expect(text).not.toContain("- caution:");
    }
    for (const [category, schema] of Object.entries(metricsSchemas[domain])) {
      const line = text.split("\n").find((l) => l.startsWith(`- \`${category}\`（`));
      expect(line, category).toBeDefined();
      for (const name of Object.keys(schema.properties ?? {})) expect(line, category).toContain(`\`${name}\``);
    }
    // 目標・属性として挙げた名前が実在すること
    const attributes = [...text.matchAll(/`(?:program\.attributes\.)?((?:target|recent_treatment|weakness|injur|allerg|current_regimen)\w*)`/g)];
    expect(attributes.length).toBeGreaterThan(0);
    for (const [, name] of attributes) expect(attributeKeysOf(domain)).toContain(name);
  });

  it("front matter がないと失敗する", () => {
    expect(() => parseSkill("# no front matter")).toThrow();
  });
});
