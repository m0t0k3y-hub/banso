import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import type { ClientProps } from "../src/auth/props";
import { requestWithdrawal } from "../src/tools/request_withdrawal";
import { addClient, callTool, mcpModern, type Seed, seed } from "./helpers";

type Result = {
  status?: string;
  preview?: string;
  confirm_token?: string;
  expires_at?: string;
  deletion_scheduled_at?: string;
  error_code?: string;
  fields?: string[];
};

let s: Seed;
let props: ClientProps;
beforeEach(async () => {
  s = await seed();
  props = { user_id: s.clientId, workspace_id: s.workspaceId, role: "client", provider_role: null };
});

const NOW = Date.parse("2026-12-19T03:00:00Z");
const MIN = 60 * 1000;

/** 時刻を固定してツール本体を呼ぶ */
async function withdraw(args: Parameters<typeof requestWithdrawal>[2], nowMs = NOW, as = props) {
  const r = await requestWithdrawal(env, as, args, nowMs);
  return { isError: r.isError ?? false, data: r.structuredContent as Result };
}

const userRow = (id = s.clientId) =>
  env.DB.prepare("SELECT status, deactivated_at, deactivated_by, deactivation_reason FROM users WHERE id = ?")
    .bind(id)
    .first<{ status: string; deactivated_at: string | null; deactivated_by: string | null; deactivation_reason: string | null }>();

describe("request_withdrawal（docs/detailed-design.md 4.6）", () => {
  it("MCP 経由で2段階で退会し、その後は接続できない", async () => {
    const first = await callTool<Result>("/mcp/client", s.clientId, "request_withdrawal", { reason: "引っ越し" });
    expect(first.isError).toBeFalsy();
    expect(first.structuredContent.status).toBe("confirmation_required");
    expect((await userRow())!.status).toBe("active");

    const second = await callTool<Result>("/mcp/client", s.clientId, "request_withdrawal", {
      reason: "引っ越し",
      confirm_token: first.structuredContent.confirm_token,
    });
    expect(second.isError).toBeFalsy();
    expect(second.structuredContent.status).toBe("deactivated");
    expect((await mcpModern("/mcp/client", s.clientId, "tools/list")).status).toBe(401);
  });

  it("1回目は実行せず、30日後の削除日と10分間有効なトークンを返す", async () => {
    const { data } = await withdraw({});
    expect(data.preview).toContain("2027-01-18");
    expect(data.expires_at).toBe("2026-12-19T03:10:00Z");
    expect(data.confirm_token).not.toContain(s.clientId);
    expect((await userRow())!.status).toBe("active");
  });

  it("2回目は無効化の日時・実行者・理由を記録する", async () => {
    const { data } = await withdraw({ reason: "引っ越し" });
    const done = await withdraw({ reason: "引っ越し", confirm_token: data.confirm_token }, NOW + MIN);
    expect(done.data).toEqual({ status: "deactivated", deletion_scheduled_at: "2027-01-18T03:01:00Z" });
    expect(await userRow()).toEqual({
      status: "deactivated",
      deactivated_at: "2026-12-19T03:01:00Z",
      deactivated_by: s.clientId,
      deactivation_reason: "引っ越し",
    });
  });

  it("同じトークンの再送は保存済みの結果を返し、無効化日時を変えない", async () => {
    const { data } = await withdraw({});
    const a = await withdraw({ confirm_token: data.confirm_token }, NOW + MIN);
    const b = await withdraw({ confirm_token: data.confirm_token }, NOW + 2 * MIN);
    expect(b).toEqual(a);
    expect((await userRow())!.deactivated_at).toBe("2026-12-19T03:01:00Z");
  });

  it("期限切れ・引数違い・改ざん・他人のトークンは CONFIRM_INVALID で、何も変えない", async () => {
    const other = await addClient(s.workspaceId, s.ownerId);
    const token = (await withdraw({ reason: "A" })).data.confirm_token!;
    const [exp, sig] = token.split(".") as [string, string];
    const results = [
      await withdraw({ reason: "A", confirm_token: token }, NOW + 10 * MIN),
      await withdraw({ reason: "B", confirm_token: token }),
      await withdraw({ reason: "A", confirm_token: `${Number(exp) + 600}.${sig}` }),
      await withdraw({ reason: "A", confirm_token: "x" }),
      await withdraw({ reason: "A", confirm_token: token }, NOW, { ...props, user_id: other }),
    ];
    for (const r of results) {
      expect(r.isError).toBe(true);
      expect(r.data).toMatchObject({ error_code: "CONFIRM_INVALID", fields: ["confirm_token"] });
    }
    expect((await userRow())!.status).toBe("active");
    expect((await userRow(other))!.status).toBe("active");
  });

  it("別のワークスペースの props や退会済みの顧客は NOT_FOUND", async () => {
    const elsewhere = await seed();
    const wrong = await withdraw({}, NOW, { ...props, workspace_id: elsewhere.workspaceId });
    expect(wrong.data.error_code).toBe("NOT_FOUND");

    const { data } = await withdraw({});
    await withdraw({ confirm_token: data.confirm_token });
    expect((await withdraw({})).data.error_code).toBe("NOT_FOUND");
  });

  it("店が停止中でも、記録の閲覧と退会だけはできる（docs/detailed-design.md 4.1）", async () => {
    await env.DB.prepare("UPDATE workspaces SET status = 'suspended' WHERE id = ?").bind(s.workspaceId).run();
    const entries = [{ category: "meal", summary: "昼食", condition_level: "normal" }];
    for (const [name, args] of [
      ["get_daily_briefing", {}],
      ["record_daily_activity", { entries }],
      ["get_contact_guide", {}],
      ["confirm_direct_notes", { note_ids: [crypto.randomUUID()] }],
    ] as const) {
      const r = await callTool<Result>("/mcp/client", s.clientId, name, args);
      expect(r.structuredContent.error_code, name).toBe("NOT_FOUND");
    }
    expect((await callTool("/mcp/client", s.clientId, "get_my_records")).isError).toBeFalsy();

    const first = await callTool<Result>("/mcp/client", s.clientId, "request_withdrawal");
    const second = await callTool<Result>("/mcp/client", s.clientId, "request_withdrawal", {
      confirm_token: first.structuredContent.confirm_token,
    });
    expect(second.structuredContent.status).toBe("deactivated");
    expect((await userRow())!.status).toBe("deactivated");
  });

  it("501字の理由は VALIDATION_FAILED", async () => {
    const r = await callTool<Result>("/mcp/client", s.clientId, "request_withdrawal", { reason: "あ".repeat(501) });
    expect(r.structuredContent).toMatchObject({ error_code: "VALIDATION_FAILED", fields: ["reason"] });
  });
});
