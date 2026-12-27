import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { MAX_SHOP_STAMPS } from "../src/data/stamps";
import { uuidv7 } from "../src/lib/ids";
import { isStampPng } from "../src/lib/png";
import { issueStampLinkToken, verifyStampLinkToken } from "../src/lib/stamp-link";
import { nowIso } from "../src/lib/time";
import { STAMP_IDS, STAMPS } from "../src/stamps";
import html from "../src/ui/direct-notes.html";
import { callTool, mcpModern, randomIp, type Seed, seed } from "./helpers";

// biome-ignore lint/suspicious/noExplicitAny: テストでは結果の形を都度確かめる
type Any = any;
const MIN = 60 * 1000;

let s: Seed;
beforeEach(async () => {
  s = await seed();
});

function chunk(type: string, data: number[] = []): number[] {
  return [0, 0, data.length >> 8, data.length & 255, ...[...type].map((c) => c.charCodeAt(0)), ...data, 0, 0, 0, 0];
}
const png = (width = 2, extra: number[] = []) =>
  new Uint8Array([
    ...[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    ...chunk("IHDR", [0, 0, width >> 8, width & 255, 0, 0, 0, 2, 8, 6, 0, 0, 0]),
    ...extra,
    ...chunk("IDAT", [1, 2, 3]),
    ...chunk("IEND"),
  ]);

async function addStaff(): Promise<string> {
  const id = uuidv7();
  await env.DB.prepare(
    "INSERT INTO users (id, workspace_id, role, provider_role, idp, idp_sub, display_name, created_at, updated_at) VALUES (?, ?, 'provider', 'staff', 'google', ?, '高橋 翔', ?, ?)",
  )
    .bind(id, s.workspaceId, `google-${id}`, nowIso(), nowIso())
    .run();
  return id;
}

const list = async (userId: string, args = {}) => (await callTool<Any>("/mcp/provider", userId, "list_stamps", args)).structuredContent;
const manageUrl = async (userId: string) => (await list(userId, { include_manage_link: true })).manage_link.url as string;
const open = (url: string) => exports.default.fetch(new Request(url, { headers: { Host: "localhost", "CF-Connecting-IP": randomIp() } }));

async function post(url: string, fields: Record<string, string | Uint8Array<ArrayBuffer>>, origin = "http://localhost"): Promise<Response> {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    form.append(name, typeof value === "string" ? value : new File([value], "stamp.png", { type: "image/png" }));
  }
  const encoded = new Response(form);
  const body = await encoded.arrayBuffer();
  return exports.default.fetch(
    new Request(url, {
      method: "POST",
      redirect: "manual",
      headers: {
        Host: "localhost",
        Origin: origin,
        "CF-Connecting-IP": randomIp(),
        "Content-Type": encoded.headers.get("Content-Type")!,
        "Content-Length": String(body.byteLength),
      },
      body,
    }),
  );
}

/** 画面から登録し、そのスタンプの id を返す */
async function upload(userId: string, label = "ナイス"): Promise<string> {
  expect((await post(await manageUrl(userId), { label, image: png() })).status).toBe(303);
  return (await list(userId)).shop_stamps.find((x: Any) => x.label === label).id;
}

/** 確認が要るときは、同意したものとして2回目まで呼ぶ */
const send = async (over: Any = {}, userId = s.ownerId) => {
  const args = {
    action: "create",
    client_id: s.clientId,
    kind: "direct_note",
    body: "この調子です",
    valid_until: new Date(Date.now() + 24 * 60 * MIN).toISOString(),
    ...over,
  };
  const call = async (more: Any = {}) =>
    (await callTool<Any>("/mcp/provider", userId, "set_timed_message", { ...args, ...more })).structuredContent;
  const r = await call();
  return r.confirm_token ? call({ confirm_token: r.confirm_token }) : r;
};

async function briefing() {
  // 直後は「開始前」になりうるので、開始をずらす（test/provider-write.test.ts と同じ）
  await env.DB.prepare("UPDATE timed_messages SET valid_from = '2026-01-01T00:00:00Z' WHERE client_id = ?").bind(s.clientId).run();
  const r = await callTool<Any>("/mcp/client", s.clientId, "get_daily_briefing");
  return { notes: r.structuredContent.direct_notes, text: r.content[0]!.text };
}

describe("共通のスタンプ（docs/detailed-design.md 14章）", () => {
  it("画面の絵と、サーバーの一覧が揃っている", () => {
    expect([...html.matchAll(/<template id="stamp-(\w+)">/g)].map((m) => m[1])).toEqual([...STAMP_IDS]);
    for (const id of STAMP_IDS) expect(html).toContain(`aria-label="スタンプ「${STAMPS[id].label}」"`);
  });

  it("伝言に添えると、顧客のブリーフィング・本人の記録・カルテに届き、絵を出せないAIアプリには言葉で渡す", async () => {
    const stamp = { id: "cheer", label: "がんばろう", emoji: "💪", image_url: null };
    expect((await send({ stamp: "cheer" })).message.stamp).toEqual(stamp);
    const { notes, text } = await briefing();
    expect(notes).toMatchObject([{ text: "この調子です", stamp }]);
    expect(text).toContain("> この調子です\n>\n> 💪 がんばろう\n>\n> （");
    const mine = await callTool<Any>("/mcp/client", s.clientId, "get_my_records");
    expect(mine.structuredContent.active_messages).toMatchObject([{ stamp }]);
    const detail = await callTool<Any>("/mcp/provider", s.ownerId, "get_client_detail", { client_id: s.clientId });
    expect(detail.structuredContent.active_messages).toMatchObject([{ stamp }]);
    expect(Object.keys(detail.structuredContent.active_messages[0])).not.toContain("shop_stamp_label");
  });

  it("付けなければ null。指導方針には付けられず、知らないスタンプは NOT_FOUND", async () => {
    expect((await send()).message.stamp).toBeNull();
    expect(await send({ kind: "ai_guidance", stamp: "cheer" })).toMatchObject({ error_code: "VALIDATION_FAILED", fields: ["stamp"] });
    expect(await send({ stamp: "angry" })).toMatchObject({ error_code: "NOT_FOUND", fields: ["stamp"] });
  });
});

describe("お店の画像", () => {
  it("スタッフが画面から登録した画像を、店の誰でも伝言に添えられ、URL から読める", async () => {
    const id = await upload(await addStaff());
    const { message } = await send({ stamp: id });
    expect(message.stamp).toEqual({ id, label: "ナイス", emoji: null, image_url: `http://localhost/stamps/image/${id}` });
    const { notes, text } = await briefing();
    expect(notes[0].stamp).toEqual(message.stamp);
    expect(text).toContain("> ［ナイス］");
    const image = await open(message.stamp.image_url);
    expect(image.headers.get("Content-Type")).toBe("image/png");
    expect(image.headers.get("Cross-Origin-Resource-Policy")).toBe("cross-origin");
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(png());
  });

  it("消すと画像は読めなくなり、送信済みの伝言には言葉だけが残る", async () => {
    const id = await upload(s.ownerId);
    await send({ stamp: id });
    expect((await post(await manageUrl(s.ownerId), { delete: id })).status).toBe(303);
    expect((await open(`http://localhost/stamps/image/${id}`)).status).toBe(404);
    expect((await briefing()).notes[0].stamp).toEqual({ id, label: "ナイス", emoji: null, image_url: null });
    expect((await list(s.ownerId)).shop_stamps).toEqual([]);
    expect(await send({ stamp: id, body: "別の伝言" })).toMatchObject({ error_code: "NOT_FOUND" });
  });

  it("スタッフが消せるのは自分の登録だけ。オーナーはすべて消せる", async () => {
    const staff = await addStaff();
    const byOwner = await upload(s.ownerId, "店長");
    const byStaff = await upload(staff, "スタッフ");
    const page = await (await open(await manageUrl(staff))).text();
    expect(page).toContain(`value="${byStaff}"`);
    expect(page).not.toContain(`value="${byOwner}"`);
    expect((await post(await manageUrl(staff), { delete: byOwner })).status).toBe(404);
    expect((await post(await manageUrl(s.ownerId), { delete: byStaff })).status).toBe(303);
    expect((await list(staff)).shop_stamps.map((x: Any) => x.id)).toEqual([byOwner]);
  });

  it("ほかの店の画像は、一覧に出ず、使えず、消せない（NOT_FOUND）", async () => {
    const id = await upload(s.ownerId);
    const other = await seed();
    expect((await list(other.ownerId)).shop_stamps).toEqual([]);
    expect(await send({ stamp: id, client_id: other.clientId }, other.ownerId)).toMatchObject({ error_code: "NOT_FOUND", fields: ["stamp"] });
    expect((await post(await manageUrl(other.ownerId), { delete: id })).status).toBe(404);
    expect((await list(s.ownerId)).shop_stamps).toHaveLength(1);
  });

  it("不正な画像・長い言葉・大きすぎる送信は登録しない", async () => {
    const url = await manageUrl(s.ownerId);
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
    for (const fields of [
      { label: "x", image: jpeg },
      { label: "x" },
      { label: "", image: png() },
      { label: "あ".repeat(13), image: png() },
      { label: "a\nb", image: png() },
    ]) {
      expect((await post(url, fields as Any)).status).toBe(400);
    }
    expect((await post(url, { label: "x", image: new Uint8Array(600 * 1024) })).status).toBe(413);
    expect((await list(s.ownerId)).shop_stamps).toEqual([]);
  });

  it("上限の件数を超えては登録できない", async () => {
    await env.DB.batch(
      Array.from({ length: MAX_SHOP_STAMPS }, (_, i) =>
        env.DB.prepare("INSERT INTO workspace_stamps (id, workspace_id, label, image, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)").bind(
          uuidv7(), s.workspaceId, `s${i}`, png(), s.ownerId, nowIso(),
        ),
      ),
    );
    expect((await post(await manageUrl(s.ownerId), { label: "x", image: png() })).status).toBe(409);
    expect((await list(s.ownerId)).shop_stamps).toHaveLength(MAX_SHOP_STAMPS);
  });

  it("言葉は HTML として解釈させない", async () => {
    await upload(s.ownerId, "<b>x</b>");
    expect(await (await open(await manageUrl(s.ownerId))).text()).not.toContain("<b>x</b>");
  });
});

describe("登録画面のリンク", () => {
  it("頼んだときだけ返す", async () => {
    expect((await list(s.ownerId)).manage_link).toBeUndefined();
    expect((await open(await manageUrl(s.ownerId))).status).toBe(200);
  });

  it("期限切れ・改ざんは無効", async () => {
    const now = Date.now();
    const { token } = await issueStampLinkToken(env.CONFIRM_TOKEN_SECRET, s.ownerId, now);
    const verify = (t: string, at = now) => verifyStampLinkToken(env.CONFIRM_TOKEN_SECRET, t, at);
    expect(await verify(token, now + 9 * MIN)).toBe(s.ownerId);
    expect(await verify(token, now + 10 * MIN)).toBeNull();
    expect(await verify(token.replace(s.ownerId, s.clientId))).toBeNull();
    expect(await verify(token.replace(/^\d+/, (exp) => String(Number(exp) + 600)))).toBeNull();
    expect((await open("http://localhost/stamps/manage/x")).status).toBe(410);
  });

  it("無効化された事業者・停止中の店・顧客・別サイトからの送信は受け付けない", async () => {
    const staff = await addStaff();
    const url = await manageUrl(staff);
    expect((await post(url, { label: "x", image: png() }, "https://evil.example")).status).toBe(410);
    await env.DB.prepare("UPDATE users SET status = 'deactivated' WHERE id = ?").bind(staff).run();
    expect((await post(url, { label: "x", image: png() })).status).toBe(410);
    const ownerUrl = await manageUrl(s.ownerId);
    await env.DB.prepare("UPDATE workspaces SET status = 'suspended' WHERE id = ?").bind(s.workspaceId).run();
    expect((await open(ownerUrl)).status).toBe(410);
    const { token } = await issueStampLinkToken(env.CONFIRM_TOKEN_SECRET, s.clientId, Date.now());
    expect((await open(`http://localhost/stamps/manage/${token}`)).status).toBe(410);
  });

  it("顧客用の接続には一覧のツールがない", async () => {
    const res = await mcpModern("/mcp/client", s.clientId, "tools/list");
    expect(await res.text()).not.toContain("list_stamps");
  });
});

describe("PNG の検査", () => {
  it("320px までの PNG だけを通し、付帯情報の入ったものは断る", () => {
    expect(isStampPng(png(320))).toBe(true);
    expect(isStampPng(png(321))).toBe(false);
    expect(isStampPng(png(2, chunk("eXIf", [1])))).toBe(false);
    expect(isStampPng(png(2, chunk("tEXt", [1])))).toBe(false);
    expect(isStampPng(png().slice(0, -1))).toBe(false);
    expect(isStampPng(new Uint8Array([...png(), 0]))).toBe(false);
  });
});
