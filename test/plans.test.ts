import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderProps } from "../src/auth/props";
import { deleteExpiredClients } from "../src/cron";
import { uuidv7 } from "../src/lib/ids";
import { msToIso, nowIso } from "../src/lib/time";
import {
  contentAt,
  describeWeekChanges,
  needsRebuild,
  nextReviewDate,
  phaseSince,
  scheduledAfter,
  validatePlanWeek,
  weekNumber,
  weekStart,
} from "../src/plans";
import { changePlanStatus } from "../src/tools/change_plan_status";
import { getClientPlan } from "../src/tools/get_client_plan";
import { saveClientPlan } from "../src/tools/save_client_plan";
import { setPlanWeek } from "../src/tools/set_plan_week";
import { addClient, callTool, type Seed, seed } from "./helpers";

type Any = Record<string, any>;
const DAY = 24 * 60 * 60 * 1000;
/** 東京の日付 date の正午 */
const noon = (date: string) => Date.parse(`${date}T03:00:00Z`);
/** 2027-01-04 は月曜 */
const START = "2027-01-04";
const NOW = noon(START);

let s: Seed;
let staffId: string;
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
  owner = { user_id: s.ownerId, workspace_id: s.workspaceId, role: "provider", provider_role: "owner" };
  staff = { user_id: staffId, workspace_id: s.workspaceId, role: "provider", provider_role: "staff" };
});

const data = async (result: Promise<{ structuredContent?: unknown }>) => (await result).structuredContent as Any;
const get = (now = NOW, client_id = s.clientId, as = owner) => data(getClientPlan(env.DB, as, { client_id }, now));
const save = (args: Any, now = NOW, as = owner) => data(saveClientPlan(env, as, { client_id: s.clientId, ...args } as never, now));
const week = (args: Any, now = NOW, as = owner) => data(setPlanWeek(env, as, { client_id: s.clientId, starts: "now", ...args } as never, now));
const change = (action: string, now = NOW, extra: Any = {}, as = owner) =>
  data(changePlanStatus(env, as, { client_id: s.clientId, action, ...extra } as never, now));
type Call = (args: Any, now?: number) => Promise<Any>;
const resume: Call = (args, now) => change("resume", now, args);
const end: Call = (args, now) => change("end", now, args);
/** 確認文に同意したものとして、2回目まで呼ぶ */
async function agreed(call: Call, args: Any = {}, now = NOW): Promise<Any> {
  const first = await call(args, now);
  expect(first).toMatchObject({ status: "confirmation_required" });
  return call({ ...args, confirm_token: first.confirm_token }, now + 1000);
}
const count = async (table: string) => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n;
async function log(date: string, category = "exercise", level = "normal", createdMs = noon(date), summary = "記録") {
  await env.DB.prepare(
    "INSERT INTO daily_logs (id, workspace_id, client_id, recorded_at, category, summary, condition_level, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(uuidv7(), s.workspaceId, s.clientId, msToIso(noon(date)), category, summary, level, msToIso(createdMs))
    .run();
}

const WEEK = {
  sessions_per_week: 3,
  items: [
    { no: 1, name: "椅子スクワット", reps: 10, sets: 3 },
    { no: 2, name: "ダンベルロー", reps: 10, sets: 3, weight_kg: 5 },
    { no: 3, name: "プランク", duration_sec: 30, sets: 3 },
  ],
  light_menu: "1と3を2セットずつ",
};
const PLAN = {
  goal: "3か月で5kg減",
  deadline: "2027-03-28",
  constraints: ["膝を深く曲げる種目はしない"],
  review_weekday: "mon",
  phases: [
    { name: "基礎", aim: "フォームと習慣", target_weeks: 4, min_weeks: 3, advance_condition: "週3回を2週続けてできた" },
    { name: "強化", aim: "重さを少しずつ上げる", target_weeks: 4 },
  ],
  first_week: WEEK,
};
const heavier = { ...WEEK, items: [{ ...WEEK.items[0], weight_kg: 4 }, WEEK.items[1], WEEK.items[2]] };

describe("計画の計算（docs/detailed-design.md 18章）", () => {
  it("週は見直しの曜日に始まり、開始日を含む週を1と数える", () => {
    expect(weekStart("2027-01-10", "mon")).toBe("2027-01-04");
    expect(weekStart("2027-01-11", "mon")).toBe("2027-01-11");
    expect(nextReviewDate("2027-01-11", "mon")).toBe("2027-01-18");
    expect([weekNumber("2027-01-06", "2027-01-10", "mon"), weekNumber("2027-01-06", "2027-01-11", "mon")]).toEqual([1, 2]);
  });

  it("今週分をあとから直しても、来週分は残る。同じ日なら新しい版が勝つ", () => {
    const at = (version: number, effective_from: string, phase_no = 1) => ({ version, effective_from, phase_no });
    const weeks = [at(1, "2027-01-04"), at(4, "2027-01-13"), at(2, "2027-01-18", 2), at(3, "2027-01-18", 2), at(5, "2027-01-25", 2)];
    expect(["2027-01-03", "2027-01-12", "2027-01-13", "2027-01-18"].map((d) => contentAt(weeks, d)?.version)).toEqual([undefined, 1, 4, 3]);
    expect(scheduledAfter(weeks, "2027-01-13")?.version).toBe(3);
    expect([phaseSince(weeks, "2027-01-14"), phaseSince(weeks, "2027-01-26")]).toEqual(["2027-01-04", "2027-01-18"]);
  });

  it("14日の休みで組み直し待ちになり、軽い活動だけでは戻らない", () => {
    const [start, act] = ["2027-01-04", "2027-01-10"];
    expect(needsRebuild([act], start, start, "2027-01-23")).toBe(false);
    expect(needsRebuild([act], start, start, "2027-01-24")).toBe(true);
    expect(needsRebuild([act, "2027-01-24"], start, start, "2027-01-25")).toBe(true);
    // 14日目より前のいつもの登録では戻らず、14日目以降の登録で戻る
    expect(needsRebuild([act], start, "2027-01-23", "2027-01-24")).toBe(true);
    expect(needsRebuild([act], start, "2027-01-24", "2027-01-25")).toBe(false);
    expect(needsRebuild([], start, start, "2027-01-18")).toBe(true);
    // 組み直したあとも、そこから14日活動がなければもう一度組み直し待ちになる。遅れて1回行っても戻らない
    expect(needsRebuild([act], start, "2027-01-24", "2027-02-06")).toBe(false);
    expect(needsRebuild([act], start, "2027-01-24", "2027-02-07")).toBe(true);
    expect(needsRebuild([act, "2027-02-06"], start, "2027-01-24", "2027-02-07")).toBe(false);
    expect(needsRebuild([act, "2027-02-08"], start, "2027-01-24", "2027-02-09")).toBe(true);
    expect(needsRebuild([act], start, "2027-02-07", "2027-02-08")).toBe(false);
  });

  it("週の内容は業種ごとに調べる", () => {
    const paths = (domain: "fitness" | "english" | "beauty_esthetic", w: unknown) => validatePlanWeek(domain, w, "week").map((i) => i.path);
    expect(paths("fitness", WEEK)).toEqual([]);
    expect(paths("fitness", { items: [] })).toEqual(["week.sessions_per_week", "week.items"]);
    expect(paths("fitness", { sessions_per_week: 2, items: [{ no: 1, name: "a" }, { no: 1, name: "b", session: 3 }] })).toEqual([
      "week.items[1].no",
      "week.items[1].session",
    ]);
    const item = (extra: Any) => ({ items: [{ no: 1, name: "単語帳", ...extra }] });
    expect(paths("english", item({ measure: "range", range: "1〜100番" }))).toEqual([]);
    expect(paths("english", item({}))).toEqual(["week.items[0].measure"]);
    expect(paths("english", item({ measure: "times", minutes: 30 }))).toEqual(["week.items[0].times", "week.items[0].minutes"]);
    expect(paths("beauty_esthetic", WEEK)).toEqual(["week"]);
  });

  it("量が増える所だけに【増】を付ける", () => {
    const lines = describeWeekChanges(WEEK, {
      sessions_per_week: 4,
      items: [{ ...WEEK.items[0]!, weight_kg: 4 }, { ...WEEK.items[1]!, no: 5, weight_kg: 4 }, { no: 3, name: "ヒップリフト", reps: 10 }],
    });
    expect(lines).toEqual([
      "・1. 椅子スクワット: 10回×3セット → 10回×3セット・4kg【増】",
      "・5. ダンベルロー: 10回×3セット・5kg → 10回×3セット・4kg",
      "・3. ヒップリフト: 10回【追加】",
      "・プランク: 30秒×3セット【削除】",
      "回数: 週3回 → 週4回【増】",
      "軽くするとき: 1と3を2セットずつ → （なし）",
    ]);
  });
});

describe("権限と状態", () => {
  it("担当外・他店の顧客は、どのツールでも NOT_FOUND", async () => {
    await agreed(save, PLAN);
    const other = await seed();
    for (const [as, client_id] of [[staff, s.clientId], [owner, other.clientId], [owner, s.ownerId]] as const) {
      for (const r of [
        await get(NOW, client_id, as),
        await save({ client_id, ...PLAN }, NOW, as),
        await week({ client_id, week: WEEK }, NOW, as),
        ...(await Promise.all(["pause", "resume", "end"].map((a) => change(a, NOW, { client_id }, as)))),
      ]) {
        expect(r).toMatchObject({ error_code: "NOT_FOUND" });
      }
    }
    expect((await get()).status).toBe("active");
  });

  it("担当スタッフは使える。退会済みは書き込めず、対象外の業種では作れない", async () => {
    const mine = await addClient(s.workspaceId, staffId);
    expect(await save({ client_id: mine, ...PLAN }, NOW, staff)).toMatchObject({ status: "confirmation_required" });
    expect(await get(NOW, mine, staff)).toMatchObject({ status: "none", plan: null });
    await env.DB.prepare("UPDATE users SET status = 'deactivated', deactivated_at = ? WHERE id = ?").bind(msToIso(NOW), mine).run();
    expect(await save({ client_id: mine, ...PLAN }, NOW, staff)).toMatchObject({ error_code: "CONFLICT" });
    await env.DB.prepare("UPDATE workspaces SET domain_type = 'beauty_esthetic' WHERE id = ?").bind(s.workspaceId).run();
    expect(await save(PLAN)).toMatchObject({ error_code: "FORBIDDEN_ACTION" });
  });

  it("計画がなければ、週の登録・停止・再開・終了は NOT_FOUND", async () => {
    for (const r of [await week({ week: WEEK }), await change("pause"), await change("resume"), await change("end")]) {
      expect(r).toMatchObject({ error_code: "NOT_FOUND" });
    }
  });
});

describe("save_client_plan（docs/detailed-design.md 4.21）", () => {
  it("MCP 経由で2段階で作る。確認するまで何も保存しない", async () => {
    const call = (args: Any) => callTool<Any>("/mcp/provider", s.ownerId, "save_client_plan", { client_id: s.clientId, ...args });
    const args = { ...PLAN, deadline: "2099-01-01" };
    const before = await count("plans");
    const preview = await call(args);
    expect(preview.structuredContent.preview).toContain("動かせない条件: 膝を深く曲げる種目はしない");
    expect(preview.structuredContent.preview).toContain("・2. ダンベルロー: 10回×3セット・5kg");
    expect(await count("plans")).toBe(before);
    const again = { ...args, confirm_token: preview.structuredContent.confirm_token };
    expect((await call(again)).structuredContent).toMatchObject({ status: "created", plan_version: 1 });
    expect((await call(again)).structuredContent).toMatchObject({ status: "created", plan_version: 1 });
    expect(await count("plans")).toBe(before + 1);
    const plan = await callTool<Any>("/mcp/provider", s.ownerId, "get_client_plan", { client_id: s.clientId });
    expect(plan.structuredContent.plan).toMatchObject({ goal: PLAN.goal, review_weekday: "mon" });
  });

  it("開始日は、省略すると今日以降で最初の見直しの曜日。途中の曜日なら短い週だと知らせる", async () => {
    expect((await save(PLAN, noon("2027-01-04"))).start_date).toBe("2027-01-04");
    expect((await save(PLAN, noon("2027-01-05"))).start_date).toBe("2027-01-11");
    const r = await save({ ...PLAN, start_date: "2027-01-06" });
    expect(r.preview).toContain("開始日: 1月6日（水）（見直しの曜日ではないので、最初の週は1月10日（日）までの短い週になります）");
    for (const start_date of ["2027-01-03", "2027-04-05"]) {
      expect(await save({ ...PLAN, deadline: null, start_date })).toMatchObject({ error_code: "VALIDATION_FAILED", fields: ["start_date"] });
    }
  });

  it("足りない項目・食い違い・定義外の項目を断る", async () => {
    expect((await save({ goal: "x" })).fields).toEqual(["review_weekday", "phases", "first_week"]);
    const phases = [{ name: "a", aim: "b", target_weeks: 2, min_weeks: 3 }];
    expect((await save({ ...PLAN, deadline: START, phases })).fields).toEqual(["deadline", "phases[0].min_weeks"]);
    const bad = await callTool<Any>("/mcp/provider", s.ownerId, "save_client_plan", {
      client_id: s.clientId,
      ...PLAN,
      phases: [{ name: "a", aim: "b", target_weeks: 2, minimum: 1 }],
    });
    expect(bad.structuredContent).toMatchObject({ error_code: "VALIDATION_FAILED", fields: ["phases[0]"] });
    expect(bad.structuredContent.fix_hint).toContain("minimum");
  });

  it("直近7日に要対応の記録があれば知らせ、確認のあとで増えたらやり直す", async () => {
    await log("2026-12-28", "condition", "urgent");
    expect((await save(PLAN)).preview).not.toContain("要対応");
    await log("2026-12-29", "condition", "urgent");
    const first = await save(PLAN);
    expect(first.preview).toContain("「要対応」の記録が1件");
    await log(START, "condition", "urgent");
    expect(await save({ ...PLAN, confirm_token: first.confirm_token })).toMatchObject({ error_code: "CONFIRM_INVALID" });
  });

  it("あとからの変更は渡した項目だけ。使っている期はなくせず、週の内容は受け取らない", async () => {
    await agreed(save, PLAN);
    const r = await save({ goal: "4kg減", constraints: [] });
    expect(r.preview).toContain("ゴール: 3か月で5kg減 → 4kg減");
    expect(r.preview).toContain("変更前の動かせない条件: 膝を深く曲げる種目はしない");
    expect(await agreed(save, { goal: "4kg減" })).toMatchObject({ status: "updated", plan_version: 2 });
    expect((await get()).plan).toMatchObject({ goal: "4kg減", constraints: PLAN.constraints, deadline: PLAN.deadline });
    expect(await save({ goal: "4kg減" })).toMatchObject({ status: "no_change" });
    expect((await save({ goal: "x", first_week: WEEK })).fields).toEqual(["first_week"]);

    await agreed(week, { week: WEEK, phase_no: 2, starts: "next_week" });
    expect((await save({ phases: PLAN.phases.slice(0, 1) })).fields).toEqual(["phases"]);
  });

  it("確認のあとで計画が変わっていたら、古い確認では変えない", async () => {
    await agreed(save, PLAN);
    const old = await save({ goal: "A" });
    await agreed(save, { goal: "B" });
    expect(await save({ goal: "A", confirm_token: old.confirm_token })).toMatchObject({ error_code: "CONFIRM_INVALID" });
    expect((await get()).plan.goal).toBe("B");
  });

  it("同時に作っても、有効な計画は1つだけ", async () => {
    const [a, b] = [await save(PLAN), await save({ ...PLAN, goal: "別" })];
    const results = await Promise.all([
      save({ ...PLAN, confirm_token: a.confirm_token }),
      save({ ...PLAN, goal: "別", confirm_token: b.confirm_token }),
    ]);
    expect(results.filter((r) => r.status === "created")).toHaveLength(1);
    const plans = await env.DB.prepare("SELECT COUNT(*) AS n FROM plans WHERE client_id = ?").bind(s.clientId).first<{ n: number }>();
    expect(plans!.n).toBe(1);
  });
});

describe("set_plan_week（docs/detailed-design.md 4.22）", () => {
  beforeEach(() => agreed(save, PLAN));

  it("来週から次の期へ進める。目安・条件・最短の週数との差と【増】を示す", async () => {
    const args = { week: heavier, phase_no: 2, starts: "next_week" };
    const r = await week(args, noon("2027-01-13"));
    expect(r.effective_from).toBe("2027-01-18");
    expect(r.preview).toContain("期: 1 基礎 → 2 強化（1期は2週。目安4週）");
    expect(r.preview).toContain("最短の週数（3週）より早く");
    expect(r.preview).toContain("1期から進む条件: 週3回を2週続けてできた");
    expect(r.preview).toContain("4kg【増】");
    expect(r.preview).toContain("動かせない条件: 膝を深く曲げる種目はしない");
    await agreed(week, args, noon("2027-01-13"));
    await log("2027-01-13");
    expect(await get(noon("2027-01-17"))).toMatchObject({ week_no: 2, current_week: { phase_no: 1 }, scheduled_week: { phase_no: 2 } });
    expect(await get(noon("2027-01-18"))).toMatchObject({ week_no: 3, phase_week_no: 1, current_week: { phase_no: 2 }, scheduled_week: null });
  });

  it("今週分を直しても、登録済みの来週分は残り、そのことを知らせる", async () => {
    await agreed(week, { week: heavier, starts: "next_week", phase_no: 2 });
    const args = { week: { ...WEEK, sessions_per_week: 2 } };
    expect((await week(args)).preview).toContain("1月11日（月）から始まる内容は、登録済みのまま変わりません。");
    expect(await agreed(week, args)).toMatchObject({ effective_from: START, phase_no: 1 });
    expect(await get()).toMatchObject({ current_week: { week: { sessions_per_week: 2 } }, scheduled_week: { phase_no: 2 } });
    // 来週分を直すとき、期を省けば来週分の期を引き継ぐ
    expect(await week({ week: WEEK, starts: "next_week" })).toMatchObject({ phase_no: 2 });
  });

  it("ない期や不適合な内容を断り、確認のあとで版が進んだらやり直す", async () => {
    expect((await week({ week: { items: [] }, phase_no: 3 })).fields).toEqual(["week.sessions_per_week", "week.items", "phase_no"]);
    const old = await week({ week: heavier });
    await agreed(week, { week: WEEK });
    expect(await week({ week: heavier, confirm_token: old.confirm_token })).toMatchObject({ error_code: "CONFIRM_INVALID" });
  });

  it("開始前の計画では、開始日の内容を直す", async () => {
    await agreed(end);
    await agreed(save, { ...PLAN, start_date: "2027-01-11" });
    expect(await get()).toMatchObject({ status: "not_started", week_no: null, current_week: null, scheduled_week: { phase_no: 1 } });
    expect(await week({ week: WEEK })).toMatchObject({ effective_from: "2027-01-11" });
    expect(await week({ week: WEEK, starts: "next_week" })).toMatchObject({ effective_from: "2027-01-18" });
  });

  it("長い休みのあとは組み直し待ち。来週分の登録では戻らず、今日からの登録で戻る", async () => {
    await log("2027-01-06");
    expect(await get(noon("2027-01-19"))).toMatchObject({ status: "active", rest_days: 13 });
    const late = noon("2027-01-20");
    // 食事の記録は活動に数えない
    await log("2027-01-15", "meal");
    expect(await get(late)).toMatchObject({ status: "rebuild", last_activity: "2027-01-06", rest_days: 14 });
    await agreed(week, { week: WEEK, starts: "next_week" }, late);
    expect((await get(late)).status).toBe("rebuild");
    await agreed(week, { week: WEEK }, late);
    expect((await get(late)).status).toBe("active");
  });
});

describe("change_plan_status（docs/detailed-design.md 4.23）", () => {
  beforeEach(() => agreed(save, PLAN));

  it("停止は1回で止まり、再開は確認が要る。もう一度止められる", async () => {
    expect(await change("pause")).toMatchObject({ status: "paused" });
    expect(await change("pause")).toMatchObject({ status: "no_change" });
    expect(await get()).toMatchObject({ status: "paused", pause: { reason: "provider", paused_by: "田中 健" } });
    const r = await agreed(resume);
    expect(r).toMatchObject({ status: "resumed" });
    expect(await resume({})).toMatchObject({ status: "no_change" });
    expect(await change("pause")).toMatchObject({ status: "paused" });
    expect((await get()).status).toBe("paused");
  });

  it("停止中も週の内容を登録でき、停止は続く", async () => {
    await change("pause");
    expect((await week({ week: heavier })).preview).toContain("停止は続きます");
    await agreed(week, { week: heavier });
    expect(await get()).toMatchObject({ status: "paused", current_week: { version: 2 } });
  });

  it("再開の確認文に停止後の体調の記録を出し、確認のあとで増えたらやり直す", async () => {
    await env.DB.prepare(
      "INSERT INTO plan_pauses (id, plan_id, reason, paused_at) SELECT ?, id, 'urgent', ? FROM plans WHERE client_id = ?",
    )
      .bind(uuidv7(), msToIso(NOW), s.clientId)
      .run();
    await log("2027-01-03", "condition", "caution", NOW - DAY, "止める前の記録");
    await log("2027-01-03", "condition", "urgent", NOW, "膝の強い痛み");
    const first = await resume({}, NOW + DAY);
    expect(first.preview).toContain("要対応の記録があったため");
    expect(first.preview).toContain("要対応: 膝の強い痛み");
    expect(first.preview).not.toContain("止める前の記録");
    expect(first.preview).toContain("・1. 椅子スクワット: 10回×3セット");
    await log("2027-01-05", "condition", "caution");
    expect(await resume({ confirm_token: first.confirm_token }, NOW + DAY)).toMatchObject({ error_code: "CONFIRM_INVALID" });
    expect((await get()).status).toBe("paused");
  });

  it("終えると計画なしに戻り、新しく作れる。同じ冪等キーの停止は1回だけ", async () => {
    const key = crypto.randomUUID();
    await change("pause", NOW, { idempotency_key: key });
    await agreed(resume);
    expect(await change("pause", NOW, { idempotency_key: key })).toMatchObject({ status: "paused" });
    expect((await get()).status).toBe("active");
    expect(await agreed(end)).toMatchObject({ status: "ended" });
    expect((await get()).status).toBe("none");
    expect(await agreed(save, { ...PLAN, goal: "次の計画" })).toMatchObject({ status: "created" });
  });
});

it("英会話の計画も作れる", async () => {
  await env.DB.prepare("UPDATE workspaces SET domain_type = 'english' WHERE id = ?").bind(s.workspaceId).run();
  const first_week = {
    items: [
      { no: 1, name: "単語帳", measure: "range", range: "1〜100番" },
      { no: 2, name: "シャドーイング", measure: "times", times: 3, note: "10分ずつ" },
    ],
    light_menu: "音読10分",
  };
  const args = { ...PLAN, constraints: [], first_week };
  expect((await save(args)).preview).toContain("・2. シャドーイング: 週3回（10分ずつ）");
  await agreed(save, args);
  await log("2027-01-06", "study");
  expect(await get(noon("2027-01-07"))).toMatchObject({ status: "active", last_activity: "2027-01-06" });
});

it("顧客の物理削除で、計画もすべて消える", async () => {
  await agreed(save, PLAN);
  await change("pause");
  const plan = await env.DB.prepare("SELECT w.id, w.plan_id FROM plan_weeks w JOIN plans p ON p.id = w.plan_id WHERE p.client_id = ?")
    .bind(s.clientId)
    .first<{ id: string; plan_id: string }>();
  await log(START);
  await env.DB.batch([
    env.DB.prepare("UPDATE daily_logs SET plan_week_id = ? WHERE client_id = ?").bind(plan!.id, s.clientId),
    env.DB.prepare("UPDATE users SET status = 'deactivated', deactivated_at = ? WHERE id = ?").bind(msToIso(NOW - 31 * DAY), s.clientId),
  ]);
  vi.spyOn(console, "log").mockImplementation(() => {});
  await deleteExpiredClients(env, NOW);
  for (const table of ["plan_versions", "plan_weeks", "plan_pauses"]) {
    const left = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE plan_id = ?`).bind(plan!.plan_id).first<{ n: number }>();
    expect(left!.n).toBe(0);
  }
  expect(await env.DB.prepare("SELECT id FROM plans WHERE id = ?").bind(plan!.plan_id).first()).toBeNull();
});
