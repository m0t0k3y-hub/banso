import commonClient from "../skills/common/client.md";
import commonProvider from "../skills/common/provider.md";
import beautyEsthetic from "../skills/domains/beauty_esthetic.md";
import english from "../skills/domains/english.md";
import fitness from "../skills/domains/fitness.md";

/**
 * SKILL本文（docs/basic-design.md 6.2）。リポジトリの Markdown を運営者が版管理し、デプロイで更新する。
 * 先頭の front matter の `version` を版番号として briefing 等に載せる。
 */
export interface Skill {
  version: string;
  text: string;
}

export type DomainType = "fitness" | "english" | "beauty_esthetic";

export function parseSkill(raw: string): Skill {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) throw new Error("SKILL file is missing front matter");
  const version = match[1]!.match(/^version:\s*(.+)$/m)?.[1]?.trim();
  if (!version) throw new Error("SKILL front matter is missing version");
  return { version, text: raw.slice(match[0].length).trim() };
}

export const commonSkills = {
  client: parseSkill(commonClient),
  provider: parseSkill(commonProvider),
} as const;

export const domainSkills: Record<DomainType, Skill> = {
  fitness: parseSkill(fitness),
  english: parseSkill(english),
  beauty_esthetic: parseSkill(beautyEsthetic),
};

/** 業種層の本文の上限（docs/detailed-design.md 4.2） */
export const DOMAIN_SKILL_MAX_CHARS = 4000;
