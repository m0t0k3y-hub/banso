import { consentOf } from "../auth/consent";
import type { ConditionLevel } from "../domains";
import { uuidv7 } from "../lib/ids";
import { addDays, localDate, msToIso, startOfLocalDayMs } from "../lib/time";
import type { PlanBody, PlanItem, PlanWeekBody, Weekday } from "../plans";
import type { DomainType } from "../skills";

/**
 * 試用のためのダミー顧客（docs/detailed-design.md 9章）。氏名も記録もすべて架空。
 * 運営者CLIが Node で直接読むので、JSON や Markdown を読むモジュールは型だけを import する。
 */

/** ダミー顧客の目印。LINE の利用者ID（"U" で始まる）とは重ならないので、本物の顧客を消すことも、ログインされることもない */
export const DEMO_SUB_PREFIX = "demo-";
export const DEMO_CLIENT_WHERE = `role = 'client' AND idp = 'line' AND substr(idp_sub, 1, ${DEMO_SUB_PREFIX.length}) = '${DEMO_SUB_PREFIX}'`;

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** 記録を作る日数 */
const HISTORY_DAYS = 30;
/** 1つの文に渡す行数（D1 の値1つの上限 2MB に収める） */
const ROWS_PER_STATEMENT = 500;

export type Scenario = "steady" | "caution" | "urgent" | "inactive" | "new";
/** 15人ごとに、順調9・caution 2・urgent 1・未記録2・登録直後1 */
const SCENARIOS: readonly Scenario[] = [
  "steady", "caution", "steady", "inactive", "steady",
  "steady", "urgent", "steady", "new", "steady",
  "caution", "steady", "inactive", "steady", "steady",
];

/** 同じ名字が2組いる（名前で探すときの聞き返しを試せるように） */
const FAMILY = [
  "佐藤", "鈴木", "高橋", "田中", "伊藤", "渡辺", "山本", "中村", "小林", "加藤",
  "吉田", "山田", "佐々木", "松本", "井上", "木村", "佐藤", "清水", "山口", "森",
  "阿部", "池田", "橋本", "石川", "鈴木", "小川", "岡田", "長谷川", "藤田", "近藤",
];
const GIVEN = [
  "美咲", "大輔", "由美", "健太", "彩", "直樹", "恵子", "翔太", "麻衣", "浩二",
  "千尋", "拓也", "真由美", "亮", "沙織", "和也", "陽子", "悠斗", "奈々", "誠",
  "友香", "隆", "理恵", "駿", "香織", "慎一", "葵", "雅人", "裕子", "蓮",
];
export const MAX_DEMO_CLIENTS = 100;

/** 計画の始まり（steady などでは、この日数だけ前から進めている） */
const PLAN_DAYS = 24;
/** 2つ目の週の内容が始まるまでの日数 */
const SECOND_CONTENT_DAYS = 14;
/** 組み直し待ちの人の、休んでいる日数（src/plans.ts の REST_DAYS より長くする） */
const REST_FOR_DAYS = 16;
/** 週の始まりから数えて、運動する日 */
const TRAINING_DAYS = [0, 2, 4, 5];
const WEEKDAYS: readonly Weekday[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

export type PlanScenario = "active" | "paused" | "urgent" | "rebuild" | "not_started";
/** 15人ごとの、長期の計画の状態（docs/detailed-design.md 9章）。null は計画なし。並びは SCENARIOS と揃える */
const PLAN_SCENARIOS: readonly (PlanScenario | null)[] = [
  "active", "active", "paused", "rebuild", null,
  "active", "urgent", "not_started", null, "active",
  null, null, null, null, null,
];

interface Log {
  category: string;
  summary: string;
  metrics: Record<string, unknown>;
  level?: ConditionLevel;
  /** 店の時刻（9.5 = 9:30） */
  hour: number;
}

interface Goal {
  attributes: Record<string, unknown>;
  plan: string;
  /** 目標を見直したときの変更（一部の顧客だけ） */
  revised: Record<string, unknown>;
}

/** 週の内容。grow は、2つ目の内容で変える量（項目の番号 → 変える値） */
interface DemoPlan {
  goal: string;
  constraints: string[];
  week: PlanWeekBody;
  grow: Record<number, Partial<PlanItem>>;
}

interface DomainContent {
  /** 長期の計画。目標（goals）と同じ順。計画を使えない業種では省く */
  plans?: { phases: PlanBody["phases"]; activity: string; list: readonly DemoPlan[]; log: (r: Random, items: readonly PlanItem[], light: boolean) => Log };
  goals: readonly Goal[];
  urgent: readonly Log[];
  caution: readonly Log[];
  /** 事業者メモ・伝言・AIへの指導方針 */
  providerNotes: readonly string[];
  messages: readonly { body: string; stamp: string | null }[];
  guidance: readonly string[];
  /** ある1日の記録。progress は期間の始めが0、終わりが1 */
  day: (r: Random, goal: number, progress: number, base: number) => Log[];
}

const CONTENT: Record<DomainType, DomainContent> = {
  fitness: {
    goals: [
      {
        attributes: { target_kcal: 1600, target_protein_g: 100, target_fat_g: 45, target_carb_g: 190, target_weight_kg: 55, training_days_per_week: 2 },
        plan: "3か月で3kgの減量。週2回の全身トレーニングと、毎食のたんぱく質を手のひら1枚分とることを続ける。",
        revised: { target_kcal: 1700, target_carb_g: 215 },
      },
      {
        attributes: { target_kcal: 2600, target_protein_g: 150, target_weight_kg: 72, training_days_per_week: 4 },
        plan: "筋肉を増やす期間。胸・背中・脚・肩に分けて週4回。重量は2週間ごとに見直す。",
        revised: { target_protein_g: 160 },
      },
      {
        attributes: { target_kcal: 1900, target_protein_g: 90, injuries: ["腰痛（以前から）"], training_days_per_week: 2 },
        plan: "腰に負担をかけずに体力をつける。体幹とお尻を中心に、反動を使わずゆっくり動かす。",
        revised: { training_days_per_week: 3 },
      },
      {
        attributes: { target_kcal: 2100, target_protein_g: 110, target_weight_kg: 65, training_days_per_week: 3 },
        plan: "春のハーフマラソン完走が目標。週2回のランニングと、週1回の下半身の筋トレを行う。",
        revised: { target_kcal: 2250 },
      },
    ],
    plans: {
      phases: [
        { name: "基礎", aim: "フォームと習慣を身につける", target_weeks: 4, min_weeks: 3, advance_condition: "決めた回数を2週続けてできた" },
        { name: "強化", aim: "重さと回数を少しずつ上げる", target_weeks: 5 },
        { name: "仕上げ", aim: "一人でも続けられる形にする", target_weeks: 3 },
      ],
      activity: "exercise",
      list: [
        {
          goal: "3か月で3kg減量する",
          constraints: ["食事を抜いて減らさない"],
          week: {
            sessions_per_week: 2,
            items: [{ no: 1, name: "スクワット", sets: 3, reps: 10, weight_kg: 20 }, { no: 2, name: "ラットプルダウン", sets: 3, reps: 10, weight_kg: 15 }, { no: 3, name: "プランク", sets: 3, duration_sec: 30 }],
            light_menu: "1を重りなしで1セットだけ",
          },
          grow: { 1: { weight_kg: 22.5 }, 3: { duration_sec: 40 } },
        },
        {
          goal: "3か月で筋肉を2kg増やす",
          constraints: ["同じ部位を2日続けて鍛えない"],
          week: {
            sessions_per_week: 4,
            items: [{ no: 1, name: "ベンチプレス", sets: 3, reps: 8, weight_kg: 40, session: 1 }, { no: 2, name: "デッドリフト", sets: 3, reps: 8, weight_kg: 50, session: 2 }, { no: 3, name: "レッグプレス", sets: 3, reps: 10, weight_kg: 80, session: 3 }, { no: 4, name: "ショルダープレス", sets: 3, reps: 10, weight_kg: 20, session: 4 }],
            light_menu: "その日の種目を1セットだけ",
          },
          grow: { 1: { weight_kg: 42.5 }, 3: { reps: 12 } },
        },
        {
          goal: "腰に負担をかけずに、階段を楽に上れるようになる",
          constraints: ["腰を反らす・ひねる種目はしない", "反動を使わない"],
          week: {
            sessions_per_week: 2,
            items: [{ no: 1, name: "ヒップリフト", sets: 3, reps: 12 }, { no: 2, name: "プランク", sets: 3, duration_sec: 20 }, { no: 3, name: "椅子スクワット", sets: 2, reps: 10, note: "ゆっくり座る" }],
            light_menu: "1を1セットだけ",
          },
          grow: { 2: { duration_sec: 30 }, 3: { sets: 3 } },
        },
        {
          goal: "春のハーフマラソンを完走する",
          constraints: ["前の週より走る時間を大きく増やさない"],
          week: {
            sessions_per_week: 3,
            items: [{ no: 1, name: "ランニング", duration_min: 30, note: "会話できるペース" }, { no: 2, name: "ランジ", sets: 2, reps: 10 }],
            light_menu: "20分のウォーキング",
          },
          grow: { 1: { duration_min: 35 } },
        },
      ],
      log: (_r, items, light) => {
        const done = (light ? items.slice(0, 1) : items).map(({ no, note: _note, session: _session, ...item }) => ({ ...item, item_no: no, ...(light && item.sets ? { sets: 1 } : {}) }));
        const names = done.map((d) => d.name).join("、");
        return {
          category: "exercise",
          summary: light ? `疲れがあったので、${names}だけを軽めに行った。` : `今週の計画の${names}を行った。`,
          metrics: { exercises: done },
          hour: 18.5,
        };
      },
    },
    urgent: [
      { category: "condition", summary: "スクワットの途中で右膝に強い痛みが出て中断した。腫れがあり、階段の上り下りがつらいとのこと。", metrics: { body_parts: ["右膝"], pain_level: 8, symptoms: ["腫れ", "強い痛み"] }, level: "urgent", hour: 19.5 },
      { category: "condition", summary: "荷物を持ち上げたときに腰に激しい痛みが走り、前かがみになれない。足に少ししびれがある。", metrics: { body_parts: ["腰"], pain_level: 8, symptoms: ["強い痛み", "しびれ"] }, level: "urgent", hour: 10 },
    ],
    caution: [
      { category: "condition", summary: "ベンチプレスの後から左肩の前側に軽い痛みがある。日常の動きには支障なし。", metrics: { body_parts: ["左肩"], pain_level: 3 }, level: "caution", hour: 20.5 },
      { category: "condition", summary: "寝不足が続いていて体が重い。今日のトレーニングは休むことにした。", metrics: { symptoms: ["だるさ", "寝不足"] }, level: "caution", hour: 8 },
      { category: "condition", summary: "ランニングの後、右のふくらはぎに張りと軽い痛みが残っている。", metrics: { body_parts: ["右ふくらはぎ"], pain_level: 3 }, level: "caution", hour: 21 },
    ],
    providerNotes: [
      "数字で成果を見せるとやる気が出るタイプ。体重だけでなく挙上重量の伸びも伝える。",
      "仕事が忙しい時期は食事が外食に寄りやすい。責めずに選び方を提案する。",
      "以前ほかのジムを3か月でやめている。来店の間隔が空いたら早めに声をかける。",
      "フォームの理解が早い。次回は重量を上げる候補。",
    ],
    messages: [
      { body: "先週のスクワット、フォームがとても安定していました。次回は少し重量を上げてみましょう。", stamp: "great" },
      { body: "食事の記録が続いていて素晴らしいです。この調子で、朝のたんぱく質も意識してみてください。", stamp: "cheer" },
      { body: "次回は体組成の測定をします。測定の2時間前までに食事を済ませておいてください。", stamp: null },
    ],
    guidance: ["たんぱく質が足りない日は、コンビニで買えるものを1つだけ提案してください。", "週末に外食が多いので、金曜の会話で週末の食事の予定をさりげなく聞いてください。"],
    day(r, goal, progress, base) {
      const meals = [
        { type: "breakfast", hour: 7.5, menu: ["ごはん", "納豆", "卵焼き", "みそ汁"], kcal: 480, p: 22, f: 14, c: 66 },
        { type: "breakfast", hour: 7.5, menu: ["オートミール", "ヨーグルト", "バナナ"], kcal: 380, p: 16, f: 8, c: 62 },
        { type: "lunch", hour: 12.5, menu: ["鶏むね肉のサラダ", "おにぎり"], kcal: 520, p: 34, f: 12, c: 68 },
        { type: "lunch", hour: 12.5, menu: ["ざるそば", "天ぷら"], kcal: 720, p: 22, f: 24, c: 100 },
        { type: "lunch", hour: 13, menu: ["しょうが焼き定食"], kcal: 850, p: 36, f: 32, c: 98 },
        { type: "dinner", hour: 19.5, menu: ["鮭の塩焼き", "ごはん", "ほうれん草のおひたし"], kcal: 610, p: 35, f: 16, c: 78 },
        { type: "dinner", hour: 20, menu: ["豚しゃぶ", "豆腐", "ごはん"], kcal: 680, p: 42, f: 26, c: 64 },
        { type: "dinner", hour: 20.5, menu: ["カレーライス"], kcal: 860, p: 22, f: 30, c: 120 },
        { type: "snack", hour: 15.5, menu: ["プロテイン"], kcal: 120, p: 21, f: 2, c: 4 },
      ];
      const logs: Log[] = sample(r, meals, 1 + Math.floor(r() * 2)).map((m) => ({
        category: "meal",
        summary: `${{ breakfast: "朝食", lunch: "昼食", dinner: "夕食", snack: "間食" }[m.type]}に${m.menu.join("、")}を食べた。`,
        metrics: { meal_type: m.type, menu: m.menu, kcal: m.kcal, protein_g: m.p, fat_g: m.f, carb_g: m.c },
        hour: m.hour,
      }));
      if (r() < 0.4) {
        const reps = 8 + Math.floor(r() * 5);
        const weight = Math.round((base * 0.6 + progress * 7.5) / 2.5) * 2.5;
        logs.push(
          goal === 3
            ? { category: "exercise", summary: "朝にランニング。会話できるくらいのペースで、最後まで気持ちよく走れた。", metrics: { exercises: [{ name: "ランニング", duration_min: 30 + Math.round(progress * 20) }], duration_min: 30 + Math.round(progress * 20) }, hour: 6.5 }
            : goal === 2
              ? { category: "exercise", summary: "体幹とお尻のトレーニング。腰の痛みは出なかった。", metrics: { exercises: [{ name: "プランク", sets: 3, duration_min: 3 }, { name: "ヒップリフト", sets: 3, reps: reps + 4 }], duration_min: 35 }, hour: 18.5 }
              : { category: "exercise", summary: `ジムで全身のトレーニング。スクワットは${weight}kgで${reps}回を3セット。`, metrics: { exercises: [{ name: "スクワット", sets: 3, reps, weight_kg: weight }, { name: "ラットプルダウン", sets: 3, reps: 10, weight_kg: Math.round(weight * 0.6) }], duration_min: 55 }, hour: 18.5 },
        );
      }
      if (r() < 0.5) {
        const drift = [-2.2, 1.4, -0.4, -1.2][goal]!;
        const weight = round1(base + drift * progress + (r() - 0.5) * 0.6);
        logs.push({ category: "body", summary: `朝の体重は${weight}kg。`, metrics: { weight_kg: weight, body_fat_pct: round1(18 + (base % 9) + (drift / 3) * progress) }, hour: 7 });
      }
      return logs;
    },
  },

  english: {
    goals: [
      { attributes: { target_cefr: "B1", target_daily_study_min: 30, weaknesses: ["過去形", "とっさの返答"] }, plan: "海外旅行で困らない会話を目指す。毎日の音読と、週1回のレッスンで場面別の会話を練習する。", revised: { target_daily_study_min: 40 } },
      { attributes: { target_cefr: "B2", target_daily_study_min: 60, weaknesses: ["長文の速読", "語彙"], exam_goal: "TOEIC 800点" }, plan: "3か月後の試験に向けて、平日は単語とリスニング、週末は模試1回分を解いて見直す。", revised: { exam_goal: "TOEIC 850点" } },
      { attributes: { target_cefr: "B2", target_daily_study_min: 45, weaknesses: ["会議での発言", "冠詞"] }, plan: "英語の会議で自分の意見を言えるようにする。毎週1つのテーマで意見を1分話し、録音して見直す。", revised: { weaknesses: ["会議での発言", "数字の聞き取り"] } },
      { attributes: { target_cefr: "A2", target_daily_study_min: 20, weaknesses: ["発音", "基本の文法"] }, plan: "学び直し。中学の文法をひと通り復習し、短い文を声に出して言えるようにする。", revised: { target_cefr: "B1" } },
    ],
    plans: {
      phases: [
        { name: "土台", aim: "毎日英語に触れる習慣をつくる", target_weeks: 4, min_weeks: 3, advance_condition: "決めた量を2週続けてできた" },
        { name: "発展", aim: "自分の言葉で話す量を増やす", target_weeks: 5 },
        { name: "仕上げ", aim: "本番に近い形で試す", target_weeks: 3 },
      ],
      activity: "study",
      list: [
        { goal: "海外旅行で困らない会話ができる", constraints: ["1日の学習は40分まで"] },
        { goal: "3か月後のTOEICで800点を取る", constraints: ["平日は1日60分まで"] },
        { goal: "英語の会議で、自分の意見を1分話せる", constraints: ["仕事が忙しい週は量を増やさない"] },
        { goal: "中学の文法をひと通り復習する", constraints: ["新しい文法は週に1つまで"] },
      ].map((p) => ({
        ...p,
        week: {
          items: [{ no: 1, name: "単語帳", measure: "range", range: "1〜100番" }, { no: 2, name: "シャドーイング", measure: "times", times: 3 }, { no: 3, name: "多読", measure: "minutes", minutes: 60 }],
          light_menu: "時間がない日は、音読10分",
        },
        grow: { 1: { range: "101〜200番" }, 2: { times: 4 } },
      })),
      log: (r, items, light) => {
        if (light) return { category: "study", summary: "時間がなかったので、音読を10分だけ行った。", metrics: { activity: "speaking", study_min: 10 }, hour: 22 };
        const item = items[Math.floor(r() * items.length)]!;
        switch (item.measure) {
          case "range": {
            const correct = 12 + Math.floor(r() * 9);
            return { category: "study", summary: `単語帳（${item.range}）を進め、確認テストは20問中${correct}問正解だった。`, metrics: { activity: "vocabulary", study_min: 20, item_no: item.no, item_done: correct >= 16, correct, questions: 20 }, hour: 8 };
          }
          case "times":
            return { category: "study", summary: `${item.name}を1回行った。`, metrics: { activity: "shadowing", study_min: 15, item_no: item.no }, hour: 21 };
          default:
            return { category: "study", summary: `${item.name}で短い読み物を読んだ。`, metrics: { activity: "reading", study_min: 20, item_no: item.no }, hour: 21.5 };
        }
      },
    },
    // 体調は記録しない（docs/detailed-design.md 13章）
    urgent: [],
    caution: [],
    providerNotes: [
      "間違いを気にして黙りがち。まず伝わったことをほめてから直す。",
      "通勤時間が長いので、耳だけでできる課題が続きやすい。",
      "語彙は十分ある。話す量を増やすことを優先する。",
      "宿題が多いと止まりやすい。1つに絞って出す。",
    ],
    messages: [
      { body: "前回のロールプレイ、言い直しながら最後まで話せたのがとてもよかったです。", stamp: "great" },
      { body: "毎日の学習が続いていますね。今週は覚えた単語を1つ、会話で使ってみましょう。", stamp: "cheer" },
      { body: "次回のレッスンでは「最近うれしかったこと」を1分で話してもらいます。少し考えておいてください。", stamp: null },
    ],
    guidance: ["会話の最後に、今日習った表現を使った質問を英語で1つだけしてください。", "添削は1回に1つまでにして、伝わったことを先に認めてください。"],
    day(r) {
      const activities = [
        { activity: "vocabulary", summary: "通勤中に単語アプリで復習した。前に間違えた単語を半分ほど思い出せた。", hour: 8, words: true },
        { activity: "listening", summary: "ニュースのポッドキャストを聞いた。大まかな内容はつかめたが、数字が聞き取りにくかった。", hour: 12.5 },
        { activity: "shadowing", summary: "短い会話のシャドーイングをした。3回目でほぼ遅れずについていけた。", hour: 21 },
        { activity: "speaking", summary: "AIを相手に、週末の予定について英語で話した。過去形で少し詰まった。", hour: 21.5 },
        { activity: "reading", summary: "短い記事を1本読み、知らない単語を書き出した。", hour: 22, words: true },
        { activity: "grammar", summary: "文法の問題集を2ページ進めた。現在完了の使い分けがわかってきた。", hour: 20 },
        { activity: "writing", summary: "今日の出来事を英語で5文書いた。冠詞の抜けを直した。", hour: 22.5 },
      ];
      return sample(r, activities, 1 + Math.floor(r() * 2)).map((a) => ({
        category: "study",
        summary: a.summary,
        metrics: { activity: a.activity, study_min: 10 + Math.floor(r() * 8) * 5, ...(a.words ? { words_learned: 5 + Math.floor(r() * 16) } : {}) },
        hour: a.hour,
      }));
    },
  },

  beauty_esthetic: {
    goals: [
      { attributes: { skin_type: "乾燥肌", current_regimen: ["低刺激の洗顔", "化粧水", "セラミド配合クリーム"] }, plan: "冬の乾燥対策。洗顔後すぐの保湿と、週2回の保湿パックを続ける。", revised: { current_regimen: ["低刺激の洗顔", "化粧水", "美容液", "セラミド配合クリーム"] } },
      { attributes: { skin_type: "混合肌", current_regimen: ["泡洗顔", "化粧水", "乳液", "日焼け止め"], recent_treatment: "毛穴洗浄" }, plan: "毛穴の目立ちを整える。こすらない洗顔と、毎日の日焼け止めを習慣にする。", revised: { recent_treatment: "毛穴洗浄（2回目）" } },
      { attributes: { skin_type: "敏感肌", current_regimen: ["ぬるま湯洗顔", "敏感肌用の化粧水", "ワセリン"], allergies: ["アルコール（化粧品）"] }, plan: "刺激を減らして肌を落ち着かせる。新しい化粧品は1つずつ、腕で試してから使う。", revised: { current_regimen: ["ぬるま湯洗顔", "敏感肌用の化粧水", "敏感肌用の乳液"] } },
      { attributes: { skin_type: "普通肌", current_regimen: ["洗顔", "化粧水", "美容液", "クリーム"], recent_treatment: "フェイシャル（リフトケア）" }, plan: "春の結婚式に向けて、月2回のフェイシャルと毎晩のマッサージを続ける。", revised: { recent_treatment: "フェイシャル（保湿ケア）" } },
    ],
    urgent: [
      { category: "condition", summary: "施術を受けた部分が赤く腫れ、強いかゆみと熱っぽさが続いている。", metrics: { body_parts: ["ほお"], pain_level: 7, symptoms: ["腫れ", "強いかゆみ", "熱感"] }, level: "urgent", hour: 9.5 },
      { category: "condition", summary: "新しいパックを使った後、まぶたまで腫れてきて目が開けにくい。", metrics: { body_parts: ["まぶた", "ほお"], symptoms: ["腫れ", "赤み"] }, level: "urgent", hour: 21 },
    ],
    caution: [
      { category: "condition", summary: "新しい美容液を使ったら、ほおに軽い赤みとヒリヒリ感が出た。使うのをやめて様子を見ている。", metrics: { body_parts: ["ほお"], pain_level: 2, symptoms: ["赤み", "ヒリヒリ感"] }, level: "caution", hour: 22 },
      { category: "condition", summary: "あごに小さな吹き出物が3つできた。寝不足が続いているとのこと。", metrics: { body_parts: ["あご"], symptoms: ["吹き出物", "寝不足"] }, level: "caution", hour: 8 },
      { category: "condition", summary: "口のまわりが乾燥して、少し粉をふいている。洗顔のときにしみる。", metrics: { body_parts: ["口のまわり"], pain_level: 2, symptoms: ["乾燥", "しみる"] }, level: "caution", hour: 7.5 },
    ],
    providerNotes: [
      "化粧品を一度にたくさん試しがち。1つずつ替えるよう伝える。",
      "結果を急ぐ傾向がある。写真ではなく本人の感じ方の変化を聞く。",
      "静かに過ごしたいタイプ。施術中の会話は少なめにする。",
      "仕事で夜が遅い。手順は3つまでに絞ると続く。",
    ],
    messages: [
      { body: "先日はご来店ありがとうございました。肌のうるおいが前回よりよくなっていました。", stamp: "thanks" },
      { body: "毎晩のお手入れが続いていて素晴らしいです。今週はお休み前の保湿を少し多めにしてみてください。", stamp: "cheer" },
      { body: "次回のご来店では、ふだんお使いの化粧水をお持ちください。一緒に使い方を見直しましょう。", stamp: null },
    ],
    guidance: ["お手入れを忘れた日も責めず、次にできることを1つだけ伝えてください。", "新しい化粧品の話が出たら、一度に替えるのは1つまでにするよう伝えてください。"],
    day(r, goal, progress) {
      const logs: Log[] = [];
      const steps = [["洗顔", "化粧水", "クリーム"], ["洗顔", "化粧水", "乳液", "日焼け止め"], ["ぬるま湯洗顔", "化粧水"], ["クレンジング", "洗顔", "化粧水", "美容液", "クリーム"]][goal]!;
      if (r() < 0.85) {
        const night = r() < 0.6;
        logs.push({ category: "homecare", summary: `${night ? "夜" : "朝"}のお手入れをした。${steps.join("、")}の順で、こすらないように気をつけた。`, metrics: { steps }, hour: night ? 22.5 : 7.5 });
      }
      if (logs.length === 0 || r() < 0.5) {
        const moisture = Math.max(1, Math.min(5, Math.round(2.4 + progress * 1.4 + (r() - 0.5))));
        logs.push({
          category: "skin",
          summary: moisture >= 4 ? "うるおいを感じる。化粧のりもよかった。" : moisture === 3 ? "肌の調子はふつう。夕方に少し乾燥を感じた。" : "全体に乾燥ぎみで、ほおがつっぱる感じがする。",
          metrics: { moisture_self: moisture, ...(moisture <= 3 ? { concerns: ["乾燥"] } : {}) },
          hour: 8,
        });
      }
      return logs;
    },
  },
};

type Random = () => number;

/** 何度作っても同じ内容になる乱数（mulberry32） */
function random(seed: number): Random {
  let a = seed * 0x9e3779b1;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** 重なりなく n 個、時刻の順に選ぶ */
function sample<T extends { hour: number }>(r: Random, items: readonly T[], n: number): T[] {
  const rest = [...items];
  const out: T[] = [];
  while (out.length < n && rest.length > 0) out.push(rest.splice(Math.floor(r() * rest.length), 1)[0]!);
  return out.sort((a, b) => a.hour - b.hour);
}

const round1 = (n: number) => Math.round(n * 10) / 10;
const at = <T>(items: readonly T[], i: number): T => items[i % items.length]!;

export interface DemoInput {
  workspaceId: string;
  domainType: DomainType;
  timezone: string;
  inactivityAlertDays: number;
  /** 担当にする事業者。順番に割り振る */
  providerIds: readonly string[];
  count: number;
  nowMs: number;
}

type Row = Record<string, string | number | null>;
export interface DemoRows {
  users: Row[];
  client_profiles: Row[];
  programs: Row[];
  plans: Row[];
  plan_versions: Row[];
  plan_weeks: Row[];
  plan_pauses: Row[];
  daily_logs: Row[];
  timed_messages: Row[];
}

export const demoScenario = (index: number): Scenario => at(SCENARIOS, index);

/** その人の計画の状態。体調を記録しない業種では、要対応で止まることがないので進行中にする */
export function demoPlanScenario(index: number, domainType: DomainType): PlanScenario | null {
  const { plans, urgent } = CONTENT[domainType];
  if (!plans) return null;
  const scenario = at(PLAN_SCENARIOS, index);
  return scenario === "urgent" && urgent.length === 0 ? "active" : scenario;
}

const demoName = (index: number) => `${at(FAMILY, index)} ${at(GIVEN, index + Math.floor(index / FAMILY.length) * 7)}`;

/** ダミー顧客の行を作る。日時は nowMs を基準に決める */
export function buildDemoRows(input: DemoInput): DemoRows {
  const rows: DemoRows = { users: [], client_profiles: [], programs: [], plans: [], plan_versions: [], plan_weeks: [], plan_pauses: [], daily_logs: [], timed_messages: [] };
  for (let i = 0; i < input.count; i++) addDemoClient(rows, input, i);
  return rows;
}

function addDemoClient(rows: DemoRows, input: DemoInput, i: number): void {
  const { workspaceId, timezone, nowMs } = input;
  const content = CONTENT[input.domainType];
  // 体調を記録しない業種では、不調の人の代わりに順調な人を作る
  const planned = demoScenario(i);
  const scenario = (planned === "urgent" || planned === "caution") && content[planned].length === 0 ? "steady" : planned;
  const r = random(i + 1);
  const today = localDate(nowMs, timezone);
  const timeOf = (daysAgo: number, hour: number) => startOfLocalDayMs(addDays(today, -daysAgo), timezone) + hour * HOUR;
  const providerId = at(input.providerIds, i);
  const goalIndex = i % content.goals.length;
  const goal = content.goals[goalIndex]!;

  // 未記録の人は、店の設定の日数を過ぎるまで記録が途切れている
  const lastDay = scenario === "inactive" ? input.inactivityAlertDays + 1 + Math.floor(r() * 5) : 0;
  const firstDay = lastDay + HISTORY_DAYS - 1;
  const registeredMs = scenario === "new" ? nowMs - HOUR : timeOf(firstDay + 5 + Math.floor(r() * 200), 11);
  const clientId = uuidv7(registeredMs);
  const registered = msToIso(registeredMs);

  rows.users.push({
    id: clientId,
    workspace_id: workspaceId,
    role: "client",
    idp: "line",
    idp_sub: `${DEMO_SUB_PREFIX}${clientId}`,
    display_name: demoName(i),
    idp_display_name: "ダミー",
    consented_at: registered,
    consent_version: consentOf(input.domainType).version,
    created_at: registered,
    updated_at: registered,
  });
  rows.client_profiles.push({
    client_id: clientId,
    workspace_id: workspaceId,
    assigned_provider_id: providerId,
    provider_note: scenario !== "new" && i % 2 === 0 ? at(content.providerNotes, i / 2) : null,
    created_at: registered,
    updated_at: registered,
  });

  const addProgram = (version: number, attributes: Record<string, unknown>, plan: string | null, reason: string | null, ms: number) =>
    rows.programs.push({
      id: uuidv7(ms),
      workspace_id: workspaceId,
      client_id: clientId,
      version,
      attributes_json: JSON.stringify(attributes),
      plan_text: plan,
      changed_by: providerId,
      change_reason: reason,
      created_at: msToIso(ms),
    });
  addProgram(1, {}, null, null, registeredMs);
  if (scenario === "new") return;
  addProgram(2, goal.attributes, goal.plan, "初回カウンセリング", registeredMs + DAY);
  if (i % 3 === 0) addProgram(3, { ...goal.attributes, ...goal.revised }, goal.plan, "経過を見て目標を見直した", timeOf(lastDay + 9, 11));

  const plan = addDemoPlan(rows, input, { index: i, clientId, providerId, goalIndex, firstDay, timeOf });

  const addLog = (daysAgo: number, log: Log, planned?: { weekId: string; light: boolean }) => {
    // 食事などが毎日ぴったり同じ時刻にならないように、30分までずらす
    const ms = timeOf(daysAgo, log.hour) + Math.floor(r() * 30) * 60_000;
    if (ms > nowMs) return;
    rows.daily_logs.push({
      id: uuidv7(ms),
      workspace_id: workspaceId,
      client_id: clientId,
      recorded_at: msToIso(ms),
      category: log.category,
      summary: log.summary,
      metrics_json: JSON.stringify(log.metrics),
      condition_level: log.level ?? "normal",
      created_at: msToIso(ms),
      plan_week_id: planned?.weekId ?? null,
      plan_light: planned?.light ? 1 : 0,
    });
  };
  const base = 52 + Math.floor(r() * 24);
  const frequency = 0.5 + r() * 0.4;
  for (let day = firstDay; day >= lastDay; day--) {
    const planned = plan?.logOn(day);
    if (planned) addLog(day, planned.log, planned);
    // 前日は必ず記録し、続けている人が「未記録」に見えないようにする
    if (day !== lastDay && day !== lastDay + 1 && r() > frequency) continue;
    for (const log of content.day(r, goalIndex, (firstDay - day) / (HISTORY_DAYS - 1), base)) {
      if (!plan?.replaces(day, log.category)) addLog(day, log);
    }
  }
  if (scenario === "urgent" || scenario === "caution") addLog(1 + (i % 2), at(content[scenario], Math.floor(i / 5)));
  // 一覧のアラートには出ない、治まった過去の不調
  if (scenario === "steady" && i % 4 === 0 && content.caution.length > 0) addLog(14, at(content.caution, i / 4));

  const addMessage = (kind: "direct_note" | "ai_guidance", body: string, stamp: string | null, confirmed: boolean) => {
    const ms = nowMs - 20 * HOUR;
    rows.timed_messages.push({
      id: uuidv7(ms),
      workspace_id: workspaceId,
      client_id: clientId,
      kind,
      body,
      valid_from: msToIso(ms),
      valid_until: msToIso(timeOf(-7, 0) - 1000),
      created_by: providerId,
      created_at: msToIso(ms),
      stamp,
      confirmed_at: confirmed ? msToIso(nowMs - 6 * HOUR) : null,
    });
  };
  if (scenario === "urgent") addMessage("direct_note", "体調はいかがですか。無理をせず、つらいときは早めに受診してください。", "takecare", false);
  else if (i % 2 === 0) {
    const m = at(content.messages, i / 2);
    addMessage("direct_note", m.body, m.stamp, scenario === "steady" && i % 4 === 0);
  }
  if (i % 5 === 0) addMessage("ai_guidance", at(content.guidance, i / 5), null, false);
}

/**
 * 長期の計画と、それに沿った記録。日はすべて「何日前か」で数える。
 * 計画のない人（登録直後の人を含む）では null
 */
function addDemoPlan(
  rows: DemoRows,
  input: DemoInput,
  c: { index: number; clientId: string; providerId: string; goalIndex: number; firstDay: number; timeOf: (daysAgo: number, hour: number) => number },
) {
  const scenario = demoPlanScenario(c.index, input.domainType);
  const content = CONTENT[input.domainType].plans;
  if (!scenario || !content) return null;
  const { list, phases, activity, log } = content;
  const source = at(list, c.goalIndex);
  // ほかの内容が変わらないように、計画には別の乱数を使う
  const r = random(1000 + c.index);
  const today = localDate(input.nowMs, input.timezone);
  const startDay = scenario === "not_started" ? -3 : scenario === "rebuild" ? Math.max(PLAN_DAYS, c.firstDay - 1) : PLAN_DAYS;
  const startDate = addDays(today, -startDay);
  // 計画と週の内容は、始まる前の日に登録したことにする
  const createdDay = Math.max(startDay + 1, 1);
  const planId = uuidv7(c.timeOf(createdDay, 12));
  const created = msToIso(c.timeOf(createdDay, 12));
  const by = { changed_by: c.providerId };

  rows.plans.push({ id: planId, workspace_id: input.workspaceId, client_id: c.clientId, start_date: startDate, created_by: c.providerId, created_at: created });
  const body: PlanBody = {
    goal: source.goal,
    deadline: addDays(startDate, 12 * 7),
    constraints: source.constraints,
    review_weekday: WEEKDAYS[new Date(`${startDate}T00:00:00Z`).getUTCDay()]!,
    phases,
  };
  rows.plan_versions.push({ plan_id: planId, version: 1, body_json: JSON.stringify(body), ...by, change_reason: null, created_at: created });

  const weeks: { id: string; from: number; body: PlanWeekBody }[] = [];
  const addWeek = (from: number, registered: number, week: PlanWeekBody, reason: string | null) => {
    const ms = c.timeOf(registered, 12);
    const id = uuidv7(ms);
    weeks.push({ id, from, body: week });
    rows.plan_weeks.push({
      id,
      plan_id: planId,
      version: weeks.length,
      effective_from: addDays(today, -from),
      phase_no: 1,
      body_json: JSON.stringify(week),
      ...by,
      change_reason: reason,
      created_at: msToIso(ms),
    });
  };
  addWeek(startDay, createdDay, source.week, null);
  if (scenario !== "rebuild" && scenario !== "not_started") {
    const items = source.week.items.map((item) => ({ ...item, ...source.grow[item.no] }));
    const from = startDay - SECOND_CONTENT_DAYS;
    addWeek(from, from + 1, { ...source.week, items }, "無理なく続けられているので、少し量を増やした");
  }

  // 要対応で止まった人は、体調の記録と同じ日に止める
  const pausedDay = scenario === "urgent" ? 1 + (c.index % 2) : scenario === "paused" ? 2 : null;
  if (pausedDay !== null) {
    const urgent = scenario === "urgent";
    const ms = c.timeOf(pausedDay, urgent ? 21 : 12);
    rows.plan_pauses.push({ id: uuidv7(ms), plan_id: planId, reason: urgent ? "urgent" : "provider", paused_at: msToIso(ms), paused_by: urgent ? null : c.providerId });
  }

  const running = (day: number) => day <= startDay && (pausedDay === null || day > pausedDay) && (scenario !== "rebuild" || day >= REST_FOR_DAYS);
  return {
    /** 計画に沿った記録に置き換える（または、休んでいて行わない）ので、ふだんの記録を使わない */
    replaces(day: number, category: string): boolean {
      if (category !== activity || day > startDay) return false;
      // 英会話は学習の記録しかないので、停止中は計画と関係のない学習として残す
      return running(day) || scenario === "rebuild" || input.domainType === "fitness";
    },
    logOn(day: number): { log: Log; weekId: string; light: boolean } | null {
      if (!running(day)) return null;
      const week = weeks.findLast((w) => w.from >= day)!;
      const perWeek = week.body.sessions_per_week;
      let items: readonly PlanItem[] = week.body.items;
      if (perWeek !== undefined) {
        const session = TRAINING_DAYS.slice(0, perWeek).indexOf((startDay - day) % 7) + 1;
        if (session === 0) return null;
        items = items.filter((item) => item.session === undefined || item.session === session);
      }
      // たまに休む。進行中の人が長く休んだように見えない程度にする
      if (day > 1 && r() < (perWeek === undefined ? 0.35 : 0.1)) return null;
      const light = r() < 0.15;
      return { log: log(r, items, light), weekId: week.id, light };
    },
  };
}

/** 行をまとめて登録する文。1回の batch で全件か0件にする */
export function insertDemoStatements(db: D1Database, rows: DemoRows): D1PreparedStatement[] {
  // 参照される側（users）から順に並べる。表と列の名前はこのファイルの中の値だけで、利用者の入力は入らない
  return (["users", "client_profiles", "programs", "plans", "plan_versions", "plan_weeks", "plan_pauses", "daily_logs", "timed_messages"] as const).flatMap((table) => {
    const all = rows[table];
    if (all.length === 0) return [];
    const columns = Object.keys(all[0]!);
    const sql = `INSERT INTO ${table} (${columns.join(", ")}) SELECT ${columns.map((c) => `json_extract(value, '$.${c}')`).join(", ")} FROM json_each(?)`;
    const statements: D1PreparedStatement[] = [];
    for (let i = 0; i < all.length; i += ROWS_PER_STATEMENT) {
      statements.push(db.prepare(sql).bind(JSON.stringify(all.slice(i, i + ROWS_PER_STATEMENT))));
    }
    return statements;
  });
}

export async function countDemoClients(db: D1Database, workspaceId: string): Promise<number> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS n FROM users WHERE workspace_id = ? AND ${DEMO_CLIENT_WHERE}`)
    .bind(workspaceId)
    .first<{ n: number }>();
  return row!.n;
}

/** ダミー顧客を物理削除する文。記録・目標・計画・伝言・担当は外部キーの CASCADE で消える */
export function deleteDemoStatement(db: D1Database, workspaceId: string): D1PreparedStatement {
  return db.prepare(`DELETE FROM users WHERE workspace_id = ? AND ${DEMO_CLIENT_WHERE}`).bind(workspaceId);
}
