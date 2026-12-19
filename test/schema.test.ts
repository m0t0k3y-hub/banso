import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { uuidv7 } from "../src/lib/ids";
import { nowIso } from "../src/lib/time";
import { seed } from "./helpers";

describe("D1 スキーマ", () => {
  it("顧客は LINE、事業者は Google 以外を拒否する（CHECK 制約）", async () => {
    const { workspaceId } = await seed();
    const now = nowIso();
    await expect(
      env.DB.prepare(
        "INSERT INTO users (id, workspace_id, role, idp, idp_sub, display_name, created_at, updated_at) VALUES (?, ?, 'client', 'google', 'x', 'x', ?, ?)",
      )
        .bind(uuidv7(), workspaceId, now, now)
        .run(),
    ).rejects.toThrow();
  });

  it("uuidv7 は時刻順に並ぶ", () => {
    const a = uuidv7(1_700_000_000_000);
    const b = uuidv7(1_700_000_000_001);
    expect(a < b).toBe(true);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
