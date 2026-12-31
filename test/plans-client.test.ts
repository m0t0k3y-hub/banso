import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ClientProps, ProviderProps } from "../src/auth/props";
import { validateEntryMetrics } from "../src/domains";
import { type ActivityLog, weekProgress } from "../src/plans";
import { changePlanStatus } from "../src/tools/change_plan_status";
import { PLAN_NOT_ACTIVE } from "../src/tools/client-plan";
import { getClientPlan } from "../src/tools/get_client_plan";
import { getDailyBriefing } from "../src/tools/get_daily_briefing";
import { getMyRecords } from "../src/tools/get_my_records";
import { PLAN_PAUSED_FOLLOW_UP, recordDailyActivity, URGENT_FOLLOW_UP } from "../src/tools/record_daily_activity";
import { saveClientPlan } from "../src/tools/save_client_plan";
import { setPlanWeek } from "../src/tools/set_plan_week";
import { addClient, callTool, type Seed, seed } from "./helpers";

type Any = Record<string, any>;
type Result = Promise<{ structuredContent?: unknown; content: unknown[] }>;
/** 東京の日付 date の正午 */
const noon = (date: string) => Date.parse(`${date}T03:00:00Z`);
/** 2027-01-04 は月曜 */
const START = "2027-01-04";
const NOW = noon(START);

let s: Seed;
let owner: ProviderProps;
let me: ClientProps;

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  s = await seed();
  owner = { user_id: s.ownerId, workspace_id: s.workspaceId, role: "provider", provider_role: "owner" };
  me = { user_id: s.clientId, workspace_id: s.workspaceId, role: "client", provider_role: null };
});

const data = async (result: Result) => (await result).structuredContent as Any;
const text = async (result: Result) => ((await result).content[0] as { text: string }).text;
async function agreed(call: (args: Any, now: number) => Result, args: Any, now: number): Promise<Any> {
  const first = await data(call(args, now));
  expect(first).toMatchObject({ status: "confirmation_required" });
  return data(call({ ...args, confirm_token: first.confirm_token }, now + 1000));
}
const save = (args: Any = {}, now = NOW) =>
  agreed((a, n) => saveClientPlan(env, owner, { client_id: s.clientId, ...a } as never, n), { ...PLAN, ...args }, now);
const week = (args: Any, now = NOW) =>
  agreed((a, n) => setPlanWeek(env, owner, { client_id: s.clientId, starts: "now", ...a } as never, n), args, now);
const status = (action: string, now = NOW) => data(changePlanStatus(env, owner, { client_id: s.clientId, action } as never, now));
const resume = (now: number) =>
  agreed((a, n) => changePlanStatus(env, owner, { client_id: s.clientId, action: "resume", ...a } as never, n), {}, now);
const plan = async (now = NOW) => (await data(getDailyBriefing(env.DB, me, now))).plan as Any;
const record = (entries: Any[], now = NOW) =>
  data(
    recordDailyActivity(env.DB, me, { entries: entries.map((e) => ({ category: "exercise", summary: "記録", condition_level: "normal", ...e })) } as never, now),
  );
const squat = (extra: Any = {}) => ({ metrics: { exercises: [{ name: "椅子スクワット", item_no: 1, sets: 3, reps: 10, ...extra }] } });
const provider = (now = NOW, extra: Any = {}) => data(getClientPlan(env.DB, owner, { client_id: s.clientId, ...extra }, now));
const rows = async () =>
  (
    await env.DB.prepare("SELECT plan_week_id, plan_light FROM daily_logs WHERE client_id = ? ORDER BY recorded_at, id")
      .bind(s.clientId)
      .all<{ plan_week_id: string | null; plan_light: number }>()
  ).results;

const WEEK = {
  sessions_per_week: 3,
  items: [
    { no: 1, name: "椅子スクワット", reps: 10, sets: 3 },
    { no: 3, name: "プランク", duration_sec: 30, sets: 3 },
  ],
  light_menu: "1を2セット",
};
const PLAN = {
  goal: "3か月で5kg減",
  constraints: ["膝を深く曲げる種目はしない"],
  review_weekday: "mon",
  change_reason: "内部の理由",
  phases: [
    { name: "基礎", aim: "フォームと習慣", target_weeks: 4, min_weeks: 3, advance_condition: "週3回を2週続けてできた" },
    { name: "強化", aim: "重さを少しずつ上げる", target_weeks: 5 },
  ],
  first_week: WEEK,
};

describe("顧客への受け渡し（docs/detailed-design.md 18.6）", () => {
  it("MCP 経由で、自分の計画だけが届く。計画がなければ null", async () => {
    const today = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
    await save({ start_date: today }, Date.now());
    const mine = await callTool<Any>("/mcp/client", s.clientId, "get_daily_briefing");
    expect(mine.structuredContent.plan).toMatchObject({ status: "active", goal: PLAN.goal, week_no: 1 });
    const other = await addClient(s.workspaceId, s.ownerId);
    for (const tool of ["get_daily_briefing", "get_my_records"]) {
      expect((await callTool<Any>("/mcp/client", other, tool)).structuredContent.plan).toBeNull();
    }
    const refs = await callTool<Any>("/mcp/client", other, "record_daily_activity", {
      entries: [{ category: "exercise", summary: "記録", condition_level: "normal", ...squat() }],
    });
    expect(refs.structuredContent).toMatchObject({ error_code: "VALIDATION_FAILED", fields: ["entries[0].metrics.exercises[0].item_no"] });
    expect(JSON.stringify(refs)).not.toContain("プランク");
  });

  it("今週の内容と進み具合を渡し、週数・進む条件・変更の理由は渡さない", async () => {
    await save();
    const p = await plan();
    expect(p).toMatchObject({
      status: "active",
      week_no: 1,
      phase_no: 1,
      phases: [{ no: 1, name: "基礎", aim: "フォームと習慣" }, { no: 2 }],
      week: { sessions_per_week: 3, items: [{ no: 1 }, { no: 3 }] },
      light_menu: "1を2セット",
      progress: { done: 0, target: 3, light: 0, items: null },
    });
    for (const json of [JSON.stringify(p), JSON.stringify((await data(getMyRecords(env.DB, me, {}, NOW))).plan)]) {
      for (const hidden of ["target_weeks", "min_weeks", "advance_condition", "2週続けて", "内部の理由", "田中"]) expect(json).not.toContain(hidden);
    }
  });

  it("停止中と開始前は内容を渡さず、代わりを勧めないよう伝える", async () => {
    await save({ start_date: "2027-01-11" });
    expect(await plan()).toMatchObject({ status: "not_started", start_date: "2027-01-11", week_no: null, week: null, light_menu: null, progress: null });
    const later = noon("2027-01-11");
    await status("pause", later);
    expect(await plan(later)).toMatchObject({ status: "paused", week: null, light_menu: null, progress: null });
    const briefing = getDailyBriefing(env.DB, me, later);
    expect(await text(briefing)).toContain(PLAN_NOT_ACTIVE.paused);
    expect(JSON.stringify(await data(briefing))).not.toContain("椅子スクワット");
  });

  it("長い休みのあとは軽い内容だけを渡し、軽い活動をしても戻らない", async () => {
    await save();
    const late = noon("2027-01-18");
    const only = { status: "rebuild", week: null, light_menu: "1を2セット", progress: null };
    expect(await plan(late)).toMatchObject(only);
    expect(await record([{ plan_light: true }], late)).toHaveProperty("saved");
    expect(await plan(noon("2027-01-19"))).toMatchObject(only);
  });

  it("本人の記録には停止中でも内容を返し、勧めないよう添える。停止中の店でも見られる", async () => {
    await save();
    await record([{ plan_light: true }]);
    await status("pause");
    await env.DB.prepare("UPDATE workspaces SET status = 'suspended' WHERE id = ?").bind(s.workspaceId).run();
    const r = getMyRecords(env.DB, me, {}, NOW);
    expect(await data(r)).toMatchObject({ plan: { status: "paused", week: { items: [{ no: 1 }, { no: 3 }] } }, logs: [{ plan_light: true }] });
    expect(await text(r)).toContain(PLAN_NOT_ACTIVE.paused);
  });
});

describe("記録との照合（docs/detailed-design.md 18.4）", () => {
  it("出来事の日に有効だった内容と結びつける", async () => {
    await save();
    await week({ week: { ...WEEK, sessions_per_week: 2 } }, noon("2027-01-06"));
    await record([{ recorded_at: "2027-01-05T12:00", ...squat() }, squat(), { recorded_at: "2027-01-06T12:30", summary: "散歩" }], noon("2027-01-06"));
    const { results } = await env.DB.prepare(
      "SELECT w.id FROM plan_weeks w JOIN plans p ON p.id = w.plan_id WHERE p.client_id = ? ORDER BY w.version",
    )
      .bind(s.clientId)
      .all<{ id: string }>();
    expect((await rows()).map((r) => r.plan_week_id)).toEqual([results[0]!.id, results[1]!.id, null]);
  });

  it("ない番号は使える番号を示して断り、全件保存しない。停止中は番号を示さない", async () => {
    await save();
    const wrong = { metrics: { exercises: [{ name: "ローイング", item_no: 2 }] } };
    const r = await record([{ category: "meal" }, wrong]);
    expect(r).toMatchObject({ error_code: "VALIDATION_FAILED", fields: ["entries[1].metrics.exercises[0].item_no"] });
    expect(r.fix_hint).toContain("1 椅子スクワット、3 プランク");
    expect(await rows()).toHaveLength(0);
    // 開始日より前の出来事には、計画の内容がない
    expect((await record([{ recorded_at: "2027-01-03T12:00", plan_light: true }])).fields).toEqual(["entries[0].plan_light"]);
    expect((await record([{ category: "meal", plan_light: true }])).fields).toEqual(["entries[0].plan_light"]);

    await status("pause");
    const paused = await record([wrong]);
    expect(paused.fix_hint).toContain("番号を外せば記録できます");
    expect(paused.fix_hint).not.toContain("椅子スクワット");
    // 停止中でも、行った事実は記録できる
    expect((await record([squat()])).saved).toHaveLength(1);
  });

  it("形の違う metrics でも、共通の形のエラーになる", async () => {
    await save();
    for (const exercises of [[null], "x", [{ name: "a", item_no: "1" }], [{ name: "a", item_no: 1.5 }]]) {
      expect(await record([{ metrics: { exercises } }])).toMatchObject({ error_code: "VALIDATION_FAILED" });
    }
  });

  it("同じ日に2回でも1回と数え、軽めが混じる日は軽めとする", async () => {
    await save();
    await record([{ recorded_at: "2027-01-04T08:00", ...squat() }, { recorded_at: "2027-01-04T11:00", ...squat({ reps: 12 }) }]);
    await record([squat({ sets: 2 }), { plan_light: true }, { summary: "散歩" }], noon("2027-01-05"));
    expect((await plan(noon("2027-01-05"))).progress).toEqual({ done: 1, target: 3, light: 1, items: null });
    const [now] = (await provider(noon("2027-01-05"))).progress;
    expect(now).toMatchObject({ week_no: 1, done: 1, light: 1, unlinked: 1 });
    expect(now.items).toEqual([
      { no: 1, name: "椅子スクワット", done: 1, target: null, last: { date: "2027-01-05", light: true, actual: { name: "椅子スクワット", sets: 2, reps: 10 } } },
      { no: 3, name: "プランク", done: 0, target: null, last: null },
    ]);
  });

  it("週の途中で変えると、回数は通して数え、項目の結果は新しい内容だけ。前の週は当時の予定で返す", async () => {
    await save();
    await record([squat()]);
    await week({ week: { ...WEEK, sessions_per_week: 2 } }, noon("2027-01-06"));
    await week({ week: { ...WEEK, sessions_per_week: 4 }, starts: "next_week", phase_no: 2 }, noon("2027-01-06"));
    const mid = (await provider(noon("2027-01-06"))).progress;
    expect(mid).toHaveLength(1);
    expect(mid[0]).toMatchObject({ done: 1, target: 2, items: [{ done: 0, last: null }, {}] });

    const next = noon("2027-01-12");
    await record([squat()], next);
    expect((await plan(next)).progress).toMatchObject({ done: 1, target: 4 });
    expect((await provider(next)).progress).toMatchObject([
      { week_no: 2, from: "2027-01-11", to: "2027-01-17", phase_no: 2, done: 1, target: 4 },
      { week_no: 1, phase_no: 1, done: 1, target: 2 },
    ]);
    await record([squat()], noon("2027-01-20"));
    expect((await provider(noon("2027-01-26"), { weeks: 1 })).progress.map((w: Any) => w.week_no)).toEqual([4, 3]);
  });

  it("作り直した計画では、前の計画の記録を数えない", async () => {
    await save();
    await record([squat()]);
    await agreed((a, n) => changePlanStatus(env, owner, { client_id: s.clientId, action: "end", ...a } as never, n), {}, NOW);
    await save({ goal: "次の計画" });
    expect((await provider()).progress).toMatchObject([{ done: 0, unlinked: 1 }]);
  });
});

describe("要対応での自動停止（docs/detailed-design.md 18.5）", () => {
  const urgent = { category: "condition", condition_level: "urgent" };
  const pauses = async () =>
    (
      await env.DB.prepare("SELECT s.reason, s.paused_by, s.resumed_at FROM plan_pauses s JOIN plans p ON p.id = s.plan_id WHERE p.client_id = ? ORDER BY s.paused_at")
        .bind(s.clientId)
        .all<Any>()
    ).results;

  it("記録と同時に止まり、2件目では増えない。再開のあとの新しい記録でまた止まる", async () => {
    await save();
    const r = await record([squat(), urgent]);
    expect(r.follow_up).toBe(URGENT_FOLLOW_UP + PLAN_PAUSED_FOLLOW_UP);
    expect(r.follow_up).not.toMatch(/通知|メール|知らせ/);
    expect((await plan()).status).toBe("paused");
    await record([{ ...urgent, summary: "別の記録" }]);
    expect(await pauses()).toEqual([{ reason: "urgent", paused_by: null, resumed_at: null }]);
    await resume(NOW + 60_000);
    expect((await plan(NOW + 120_000)).status).toBe("active");
    await record([{ ...urgent, summary: "再開のあと" }], NOW + 180_000);
    expect(await pauses()).toHaveLength(2);
    expect((await plan(NOW + 180_000)).status).toBe("paused");
  });

  it("caution・8日前の出来事・計画なしでは止めない。ほかの顧客の計画にも触れない", async () => {
    expect((await record([urgent])).follow_up).toBe(URGENT_FOLLOW_UP);
    await save();
    await record([{ category: "condition", condition_level: "caution" }]);
    expect((await record([{ ...urgent, recorded_at: "2026-12-28T12:00" }])).follow_up).toBe(URGENT_FOLLOW_UP);
    const other: ClientProps = { ...me, user_id: await addClient(s.workspaceId, s.ownerId) };
    await recordDailyActivity(env.DB, other, { entries: [{ ...urgent, summary: "ほかの顧客" }] } as never, NOW);
    expect(await pauses()).toEqual([]);
    await record([{ ...urgent, recorded_at: "2026-12-29T12:00" }]);
    expect(await pauses()).toHaveLength(1);
  });

  it("記録の保存に失敗したら、停止もしない", async () => {
    await save();
    await env.DB.prepare("CREATE TRIGGER fail_log BEFORE INSERT ON idempotency_keys WHEN NEW.tool_name = 'record_daily_activity' BEGIN SELECT RAISE(ABORT, 'fail'); END").run();
    try {
      await expect(record([urgent])).rejects.toThrow();
    } finally {
      await env.DB.prepare("DROP TRIGGER fail_log").run();
    }
    expect([await rows(), await pauses()]).toEqual([[], []]);
  });
});

describe("英会話", () => {
  const items = [
    { no: 1, name: "単語帳", measure: "range", range: "1〜100番" },
    { no: 2, name: "シャドーイング", measure: "times", times: 3 },
    { no: 3, name: "多読", measure: "minutes", minutes: 60 },
  ];
  beforeEach(async () => {
    await env.DB.prepare("UPDATE workspaces SET domain_type = 'english' WHERE id = ?").bind(s.workspaceId).run();
    await save({ constraints: [], first_week: { items, light_menu: "音読10分" } });
  });
  const study = (metrics: Any, extra: Any = {}) => ({ category: "study", metrics, ...extra });

  it("項目ごとに数え、軽めは件数だけ。体調では止まらない", async () => {
    await record([
      study({ item_no: 1, item_done: true, correct: 80, questions: 100 }),
      study({ item_no: 2 }),
      study({ item_no: 2 }, { summary: "2回目" }),
      study({ item_no: 3, study_min: 12.5 }),
      study({ item_no: 3, study_min: 30 }, { plan_light: true }),
      study({ study_min: 10 }, { condition_level: "urgent" }),
    ]);
    expect(await plan()).toMatchObject({ status: "active" });
    expect((await plan()).progress).toEqual({
      done: null,
      target: null,
      light: 1,
      items: [
        { no: 1, name: "単語帳", done: 1, target: 1 },
        { no: 2, name: "シャドーイング", done: 2, target: 3 },
        { no: 3, name: "多読", done: 12.5, target: 60 },
      ],
    });
    const [now] = (await provider()).progress;
    expect(now).toMatchObject({ unlinked: 1, items: [{ last: { actual: { correct: 80, questions: 100 } } }, {}, {}] });
  });

  it("範囲の項目以外の item_done と、問題数を超える正答数を断る", async () => {
    const fields = async (metrics: Any) => (await record([study(metrics)])).fields;
    expect(await fields({ item_no: 2, item_done: true })).toEqual(["entries[0].metrics.item_done"]);
    expect(await fields({ item_done: true })).toEqual(["entries[0].metrics.item_done"]);
    expect(await fields({ correct: 11, questions: 10 })).toEqual(["entries[0].metrics.correct"]);
    expect(validateEntryMetrics("english", "study", { item_done: "はい" }, "e")).toEqual([
      { path: "e.metrics.item_done", message: "true か false にしてください" },
    ]);
  });
});

it("番号のない記録だけの週は、0回と結びつかない件数を返す", () => {
  const log: ActivityLog = { date: START, plan_week_id: null, plan_light: false, metrics: null };
  expect(weekProgress("fitness", { id: "w", body: WEEK }, [log, log])).toMatchObject({ done: 0, light: 0, unlinked: 2 });
});
