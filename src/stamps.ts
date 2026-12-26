import { z } from "zod";
import { ORIGIN } from "./auth/server";

/** お店の画像の配信（src/stamp-routes.ts） */
export const STAMP_IMAGE_PATH = "/stamps/image";

/**
 * 伝言に添えられるスタンプ（docs/detailed-design.md 14章）。
 * 絵は src/ui/direct-notes.html の <template id="stamp-{id}">。足すときは両方に足す（テストで検査）。
 * 登録済みの伝言が参照するので、id は消さない・意味を変えない。
 */
export const STAMP_IDS = ["cheer", "great", "thanks", "goodwork", "congrats", "itsok", "takecare", "seeyou"] as const;
export type StampId = (typeof STAMP_IDS)[number];

/** emoji と label は、絵を表示できないAIアプリと、事業者側のAIへの説明に使う */
export const STAMPS: Record<StampId, { label: string; emoji: string; use: string }> = {
  cheer: { label: "がんばろう", emoji: "💪", use: "背中を押したいとき" },
  great: { label: "すごい！", emoji: "🌟", use: "成果や努力をほめるとき" },
  thanks: { label: "ありがとう", emoji: "💗", use: "感謝を伝えるとき" },
  goodwork: { label: "おつかれさま", emoji: "🍵", use: "一日や区切りをねぎらうとき" },
  congrats: { label: "おめでとう", emoji: "🎉", use: "達成や誕生日を祝うとき" },
  itsok: { label: "大丈夫だよ", emoji: "🍀", use: "不安をやわらげたいとき" },
  takecare: { label: "お大事に", emoji: "🩹", use: "体調やケガを気づかうとき" },
  seeyou: { label: "待ってるね", emoji: "👋", use: "次に会うのを楽しみにするとき" },
};

export const stampSchema = z.object({
  id: z.string(),
  label: z.string(),
  /** 共通スタンプだけにある */
  emoji: z.string().nullable(),
  /** お店の画像だけにある。消された画像は null（言葉だけを見せる） */
  image_url: z.string().nullable(),
});
export type Stamp = z.infer<typeof stampSchema>;

/** 伝言の行と一緒に読む列（src/data/stamps.ts の STAMP_COLUMNS） */
export interface StampColumns {
  stamp: string | null;
  shop_stamp_label: string | null;
  shop_stamp_has_image: number;
}

export function commonStamp(id: StampId): Stamp {
  return { id, label: STAMPS[id].label, emoji: STAMPS[id].emoji, image_url: null };
}

export function shopStamp(id: string, label: string, hasImage = true): Stamp {
  return { id, label, emoji: null, image_url: hasImage ? `${ORIGIN}${STAMP_IMAGE_PATH}/${id}` : null };
}

export const isCommonStamp = (id: string): id is StampId => (STAMP_IDS as readonly string[]).includes(id);

/** D1 の値をツールの結果の形にする。知らない id は、スタンプなしとして扱う */
export function stampOf(row: StampColumns): Stamp | null {
  if (!row.stamp) return null;
  if (isCommonStamp(row.stamp)) return commonStamp(row.stamp);
  return row.shop_stamp_label === null ? null : shopStamp(row.stamp, row.shop_stamp_label, row.shop_stamp_has_image === 1);
}

/** 絵を出せないところでの見せ方 */
export const stampText = (stamp: Stamp) => (stamp.emoji ? `${stamp.emoji} ${stamp.label}` : `［${stamp.label}］`);
