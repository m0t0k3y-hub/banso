import { z } from "zod";
import type { Plan, PlanState } from "../data/plans";
import { type PlanStatus, weekNumber, weekProgress, weekStart } from "../plans";
import type { DomainType } from "../skills";

/**
 * 顧客に渡す長期の計画（docs/detailed-design.md 18.6）。
 * 期の週数と進む条件、変更した人と理由は、事業者だけの情報なので渡さない。
 */
export const clientPlanSchema = z.object({
  /** paused=停止中、not_started=開始前、rebuild=長い休みのあとで組み直し待ち、active=進行中 */
  status: z.enum(["paused", "not_started", "rebuild", "active"]),
  goal: z.string(),
  start_date: z.string(),
  deadline: z.string().nullable(),
  constraints: z.array(z.string()),
  /** 何週目か。開始前は null */
  week_no: z.number().int().nullable(),
  review_weekday: z.string(),
  phase_no: z.number().int().nullable(),
  phases: z.array(z.object({ no: z.number().int(), name: z.string(), aim: z.string() })),
  week: z
    .object({ sessions_per_week: z.number().int().optional(), items: z.array(z.record(z.string(), z.unknown())) })
    .nullable(),
  light_menu: z.string().nullable(),
});

/** 今週の進み具合。fitness は done / target（日数）、english は items（項目ごと） */
export const clientProgressSchema = z.object({
  done: z.number().nullable(),
  target: z.number().nullable(),
  light: z.number().int(),
  items: z.array(z.object({ no: z.number().int(), name: z.string(), done: z.number(), target: z.number().nullable() })).nullable(),
});

export const briefingPlanSchema = clientPlanSchema.extend({ progress: clientProgressSchema.nullable() });

type ClientPlan = z.infer<typeof clientPlanSchema>;
type BriefingPlan = z.infer<typeof briefingPlanSchema>;

/** 進行中でないときに、結果の文章に添える指示 */
export const PLAN_NOT_ACTIVE: Record<Exclude<PlanStatus, "none" | "active">, string> = {
  paused:
    "長期の計画は、担当者が再開するまでお休みです。計画や program.plan_text のメニューを勧めず、再開の時期や代わりのメニューも提案しないでください。聞かれたら、担当者への確認を勧めてください。",
  not_started: "長期の計画は、まだ始まっていません（start_date から）。始まる前に計画の内容を勧めないでください。",
  rebuild:
    "長い休みのあとで、長期の計画は担当者の組み直しを待っています。休む前の量に戻すよう勧めないでください。勧めてよいのは light_menu だけです。light_menu がなければ、担当者への確認を勧めてください。",
};

function overview(plan: Plan, state: PlanState): Omit<ClientPlan, "week" | "light_menu"> {
  const { goal, deadline, constraints, review_weekday, phases } = plan.body;
  return {
    status: state.status,
    goal,
    start_date: plan.start_date,
    deadline,
    constraints,
    week_no: state.today < plan.start_date ? null : weekNumber(plan.start_date, state.today, review_weekday),
    review_weekday,
    phase_no: state.current?.phase_no ?? null,
    phases: phases.map(({ name, aim }, i) => ({ no: i + 1, name, aim })),
  };
}

function content(row: PlanState["current"]): Pick<ClientPlan, "week" | "light_menu"> {
  if (!row) return { week: null, light_menu: null };
  const { light_menu, items, ...rest } = row.body;
  return { week: { ...rest, items: items.map((item) => ({ ...item })) }, light_menu: light_menu ?? null };
}

/**
 * ブリーフィングで渡す計画。勧めてはいけない内容は、AIに頼るだけでなく、ここで渡さない。
 */
export function toBriefingPlan(domain: DomainType, plan: Plan, state: PlanState): BriefingPlan {
  const base = overview(plan, state);
  const { week, light_menu } = content(state.current);
  if (state.status === "rebuild") return { ...base, week: null, light_menu, progress: null };
  if (state.status !== "active" || !state.current) return { ...base, week: null, light_menu: null, progress: null };

  const from = weekStart(state.today, plan.body.review_weekday);
  const { done, target, light, items } = weekProgress(domain, state.current, state.logs.filter((l) => l.date >= from));
  const perItem = done === null ? items.map((i) => ({ no: i.no, name: i.name, done: i.done, target: i.target })) : null;
  return { ...base, week, light_menu, progress: { done, target, light, items: perItem } };
}

/** 本人への開示用。状態によらず、いまの内容（開始前は最初の内容）を渡す */
export function toRecordedPlan(plan: Plan, state: PlanState): ClientPlan {
  return { ...overview(plan, state), ...content(state.current ?? state.scheduled) };
}
