import { describe, expect, it } from "vitest";
import { DOMAIN_SKILL_MAX_CHARS, domainSkills, parseSkill } from "../src/skills";

describe("SKILL", () => {
  it.each(Object.entries(domainSkills))("業種層 %s は %s 文字以内", (_domain, skill) => {
    expect(skill.text.length).toBeLessThanOrEqual(DOMAIN_SKILL_MAX_CHARS);
    expect(skill.version).toMatch(/\S/);
  });

  it("front matter がないと失敗する", () => {
    expect(() => parseSkill("# no front matter")).toThrow();
  });
});
