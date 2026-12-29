import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import type { ProviderProps } from "../src/auth/props";
import { MAX_POLICIES } from "../src/data/guidance-policies";
import { uuidv7 } from "../src/lib/ids";
import { nowIso } from "../src/lib/time";
import { assignGuidancePolicy } from "../src/tools/assign_guidance_policy";
import { listGuidancePolicies } from "../src/tools/list_guidance_policies";
import { manageGuidancePolicy } from "../src/tools/manage_guidance_policy";
import { addClient, callTool, mcpModern, type Seed, seed } from "./helpers";

type Any = Record<string, any>;

let s: Seed;
let staffId: string;
let staffClient: string;
let owner: ProviderProps;
let staff: ProviderProps;

beforeEach(async () => {
  s = await seed();
  staffId = uuidv7();
  await env.DB.prepare(
    "INSERT INTO users (id, workspace_id, role, provider_role, idp, idp_sub, display_name, created_at, updated_at) VALUES (?, ?, 'provider', 'staff', 'google', ?, '中村 翔', ?, ?)",
  )
    .bind(staffId, s.workspaceId, `google-${staffId}`, nowIso(), nowIso())
    .run();
  staffClient = await addClient(s.workspaceId, staffId);
  owner = { user_id: s.ownerId, workspace_id: s.workspaceId, role: "provider", provider_role: "owner" };
  staff = { user_id: staffId, workspace_id: s.workspaceId, role: "provider", provider_role: "staff" };
});

const data = async (result: Promise<{ structuredContent?: unknown }>) => (await result).structuredContent as Any;
const manage = (args: Any, as = owner) => data(manageGuidancePolicy(env, as, args as never));
const assign = (args: Any, as = owner) => data(assignGuidancePolicy(env, as, args as never));
const list = (args: Any = {}, as = owner) => data(listGuidancePolicies(env.DB, as, args as never));

/** 確認に同意したものとして2回目まで呼ぶ */
async function confirmed(call: typeof manage, args: Any, as = owner): Promise<Any> {
  const preview = await call(args, as);
  expect(preview.status, JSON.stringify(preview)).toBe("confirmation_required");
  return call({ ...args, confirm_token: preview.confirm_token }, as);
}
const create = async (name: string, body = `${name}の方針`, is_standard = false): Promise<string> =>
  (await confirmed(manage, { action: "create", name, body, is_standard })).policy.id;

/** 顧客のAIに渡る店の指導方針（優先度5） */
async function delivered(clientId: string): Promise<Any | undefined> {
  const { structuredContent } = await callTool<Any>("/mcp/client", clientId, "get_daily_briefing");
  return structuredContent.instructions.find((i: Any) => i.priority === 5);
}

describe("お店の指導方針（docs/detailed-design.md 15章）", () => {
  it("MCP 経由で、選んでいない顧客には標準、選んだ顧客には選んだ型だけが届き、標準に戻せる", async () => {
    expect(await delivered(s.clientId)).toBeUndefined();
    const args = { action: "create", name: "標準", body: "まず共感する", is_standard: true };
    const preview = await callTool<Any>("/mcp/provider", s.ownerId, "manage_guidance_policy", args);
    expect(preview.structuredContent.preview).toContain("まず共感する");
    expect(preview.structuredContent.preview).toContain("この型を使う顧客: 2人");
    expect((await list()).policies).toEqual([]);
    await callTool("/mcp/provider", s.ownerId, "manage_guidance_policy", { ...args, confirm_token: preview.structuredContent.confirm_token });
    const diet = await create("減量向け", "食事の話を多めに");
    expect(await delivered(s.clientId)).toMatchObject({ source: "お店の指導方針（標準）", version: "1", text: "まず共感する" });

    const choose = { client_id: staffClient, policy_id: diet };
    const first = await callTool<Any>("/mcp/provider", staffId, "assign_guidance_policy", choose);
    expect(first.structuredContent.preview).toContain("「標準」（標準） → 「減量向け」");
    expect(first.structuredContent.preview).toContain("食事の話を多めに");
    expect(await delivered(staffClient)).toMatchObject({ text: "まず共感する" });
    await callTool("/mcp/provider", staffId, "assign_guidance_policy", { ...choose, confirm_token: first.structuredContent.confirm_token });
    expect(await delivered(staffClient)).toMatchObject({ source: "お店の指導方針（減量向け）", text: "食事の話を多めに" });
    expect(await delivered(s.clientId)).toMatchObject({ text: "まず共感する" });

    const detail = await callTool<Any>("/mcp/provider", staffId, "get_client_detail", { client_id: staffClient });
    expect(detail.structuredContent.guidance_policy).toEqual({ id: diet, name: "減量向け", version: 1, selected: true });
    const records = await callTool<Any>("/mcp/client", staffClient, "get_my_records");
    expect(records.structuredContent.guidance_policy).toEqual({ name: "減量向け", body: "食事の話を多めに" });

    expect(await assign(choose)).toMatchObject({ status: "no_change" });
    expect(await confirmed(assign, { client_id: staffClient, policy_id: null }, staff)).toMatchObject({ guidance_policy: { selected: false } });
    expect(await delivered(staffClient)).toMatchObject({ text: "まず共感する" });
  });

  it("直すと使っている顧客に反映され、履歴の本文で元に戻せる", async () => {
    const id = await create("標準", "A", true);
    const r = await manage({ action: "update", policy_id: id, body: "B" });
    expect(r.preview).toContain("今の本文:\nA\n新しい本文:\nB");
    expect(await confirmed(manage, { action: "update", policy_id: id, body: "B", change_reason: "見直し" })).toMatchObject({ policy: { version: 2 } });
    expect(await delivered(s.clientId)).toMatchObject({ version: "2", text: "B" });
    const { detail } = await list({ policy_id: id });
    expect(detail.history).toMatchObject([
      { version: 2, body: "B", change_reason: "見直し", changed_by: "田中 健" },
      { version: 1, body: "A" },
    ]);
    await confirmed(manage, { action: "update", policy_id: id, body: detail.history[1].body });
    expect(await delivered(s.clientId)).toMatchObject({ version: "3", text: "A" });
    expect(await manage({ action: "update", policy_id: id, body: "A" })).toMatchObject({ status: "no_change" });
  });

  it("標準は1つだけで、替えると前の標準は外れる。外すこともできる", async () => {
    const a = await create("A", "a", true);
    const b = await create("B", "b", true);
    expect((await list()).policies.map((p: Any) => [p.id, p.is_standard, p.client_count])).toEqual([
      [b, true, 2],
      [a, false, 0],
    ]);
    // 標準の指定だけなら版は増えない
    expect(await confirmed(manage, { action: "update", policy_id: a, is_standard: true })).toMatchObject({ policy: { version: 1, is_standard: true } });
    expect(await delivered(s.clientId)).toMatchObject({ text: "a" });
    await confirmed(manage, { action: "update", policy_id: a, is_standard: false });
    expect(await delivered(s.clientId)).toBeUndefined();
  });

  it("消すと、選んでいた顧客は標準に戻り、同じ名前でまた作れる", async () => {
    await create("標準", "std", true);
    const id = await create("減量向け");
    await confirmed(assign, { client_id: s.clientId, policy_id: id });
    const args = { action: "delete", policy_id: id };
    const { preview, confirm_token } = await manage(args);
    expect(preview).toContain("次の1人は、標準の「標準」に変わります");
    expect(preview).toContain("佐藤 花子");
    // 確認のあとで選ぶ顧客が増えたら、確認からやり直す
    await confirmed(assign, { client_id: staffClient, policy_id: id });
    expect(await manage({ ...args, confirm_token })).toMatchObject({ error_code: "CONFIRM_INVALID" });
    expect(await confirmed(manage, args)).toEqual({ status: "deleted" });
    expect(await delivered(s.clientId)).toMatchObject({ text: "std" });
    expect(await assign({ client_id: s.clientId, policy_id: id })).toMatchObject({ error_code: "NOT_FOUND" });
    expect(await list({ policy_id: id })).toMatchObject({ error_code: "NOT_FOUND" });
    await create("減量向け");
  });

  it("スタッフは型を変えられず、担当外の顧客には選べない。件数も自分の担当だけ", async () => {
    const id = await create("標準", "x", true);
    for (const args of [{ action: "create", name: "y", body: "y" }, { action: "update", policy_id: id, body: "y" }, { action: "delete", policy_id: id }]) {
      expect(await manage(args, staff)).toMatchObject({ error_code: "FORBIDDEN_ACTION" });
    }
    expect(await assign({ client_id: s.clientId, policy_id: id }, staff)).toMatchObject({ error_code: "NOT_FOUND" });
    expect((await list({}, staff)).policies).toMatchObject([{ id, client_count: 1 }]);
  });

  it("他店の型と顧客は NOT_FOUND で、一覧にも出ず、標準も混ざらない", async () => {
    const id = await create("標準", "x", true);
    const other = await seed();
    const outsider: ProviderProps = { user_id: other.ownerId, workspace_id: other.workspaceId, role: "provider", provider_role: "owner" };
    const notFound = { error_code: "NOT_FOUND" };
    expect((await list({}, outsider)).policies).toEqual([]);
    expect(await list({ policy_id: id }, outsider)).toMatchObject(notFound);
    expect(await manage({ action: "update", policy_id: id, body: "y" }, outsider)).toMatchObject(notFound);
    expect(await manage({ action: "delete", policy_id: id }, outsider)).toMatchObject(notFound);
    expect(await assign({ client_id: other.clientId, policy_id: id }, outsider)).toMatchObject(notFound);
    expect(await assign({ client_id: s.clientId, policy_id: null }, outsider)).toMatchObject(notFound);
    expect(await delivered(other.clientId)).toBeUndefined();
  });

  it("確認のあとで中身が変わった型は、確認からやり直す。同じ確認の再送は二重に作らない", async () => {
    const id = await create("A", "a");
    const update = { action: "update", policy_id: id, body: "b" };
    const choose = { client_id: s.clientId, policy_id: id };
    const [u, c] = [await manage(update), await assign(choose)];
    await confirmed(manage, { action: "update", policy_id: id, body: "c" });
    expect(await manage({ ...update, confirm_token: u.confirm_token })).toMatchObject({ error_code: "CONFIRM_INVALID" });
    expect(await assign({ ...choose, confirm_token: c.confirm_token })).toMatchObject({ error_code: "CONFIRM_INVALID" });

    const args = { action: "create", name: "B", body: "b" };
    const { confirm_token } = await manage(args);
    const made = await manage({ ...args, confirm_token });
    expect(await manage({ ...args, confirm_token })).toEqual(made);
    expect((await list()).policies).toHaveLength(2);
  });

  it("必須の欠落・同じ名前・件数の上限を確認の前に返す", async () => {
    expect(await manage({ action: "create" })).toMatchObject({ error_code: "VALIDATION_FAILED", fields: ["name", "body"] });
    expect(await manage({ action: "update", body: "x" })).toMatchObject({ fields: ["policy_id"] });
    await create("A");
    expect(await manage({ action: "create", name: "A", body: "x" })).toMatchObject({ error_code: "VALIDATION_FAILED", fields: ["name"] });
    const long = await callTool<Any>("/mcp/provider", s.ownerId, "manage_guidance_policy", { action: "create", name: "長い", body: "あ".repeat(2001) });
    expect(long.structuredContent).toMatchObject({ error_code: "VALIDATION_FAILED", fields: ["body"] });
    const now = nowIso();
    await env.DB.batch(
      Array.from({ length: MAX_POLICIES - 1 }, (_, i) => uuidv7() + i).flatMap((id, i) => [
        env.DB.prepare("INSERT INTO guidance_policies (id, workspace_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").bind(id, s.workspaceId, `型${i}`, now, now),
        env.DB.prepare("INSERT INTO guidance_policy_versions (policy_id, version, name, body, changed_by, created_at) VALUES (?, 1, ?, 'x', ?, ?)").bind(id, `型${i}`, s.ownerId, now),
      ]),
    );
    expect(await manage({ action: "create", name: "もう1つ", body: "x" })).toMatchObject({ error_code: "LIMIT_EXCEEDED" });
  });

  it("顧客用エンドポイントには管理のツールを出さない", async () => {
    const res = await mcpModern("/mcp/client", s.clientId, "tools/list");
    const { result } = (await res.json()) as { result: { tools: { name: string }[] } };
    expect(result.tools.filter((t) => t.name.includes("guidance"))).toEqual([]);
  });
});
