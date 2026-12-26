import type { ProviderProps } from "../auth/props";
import { uuidv7 } from "../lib/ids";
import { msToIso } from "../lib/time";

/** お店が登録したスタンプ画像（docs/detailed-design.md 2.6・14章）。店の事業者なら誰の画像でも使える。 */

export const MAX_SHOP_STAMPS = 20;

/** 伝言（別名 m）と一緒に読む列と結合。画像の中身は読まない */
export const STAMP_COLUMNS = "m.stamp, st.label AS shop_stamp_label, st.image IS NOT NULL AS shop_stamp_has_image";
export const STAMP_JOIN = "LEFT JOIN workspace_stamps st ON st.id = m.stamp AND st.workspace_id = m.workspace_id";

export interface ShopStampRow {
  id: string;
  label: string;
  created_by: string;
  created_by_name: string;
}

export async function listShopStamps(db: D1Database, workspaceId: string): Promise<ShopStampRow[]> {
  const { results } = await db
    .prepare(
      `SELECT s.id, s.label, s.created_by, u.display_name AS created_by_name
         FROM workspace_stamps s JOIN users u ON u.id = s.created_by
        WHERE s.workspace_id = ? AND s.deleted_at IS NULL ORDER BY s.id`,
    )
    .bind(workspaceId)
    .all<ShopStampRow>();
  return results;
}

export function findShopStamp(db: D1Database, workspaceId: string, id: string) {
  return db
    .prepare("SELECT id, label FROM workspace_stamps WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL")
    .bind(id, workspaceId)
    .first<{ id: string; label: string }>();
}

/** 上限に達していれば false。同時に送られても超えないよう、件数は挿入と同じ文で確かめる */
export async function addShopStamp(
  db: D1Database,
  props: ProviderProps,
  stamp: { label: string; image: ArrayBuffer },
  nowMs: number,
): Promise<boolean> {
  const { meta } = await db
    .prepare(
      `INSERT INTO workspace_stamps (id, workspace_id, label, image, created_by, created_at)
       SELECT ?, ?, ?, ?, ?, ?
        WHERE (SELECT COUNT(*) FROM workspace_stamps WHERE workspace_id = ? AND deleted_at IS NULL) < ?`,
    )
    .bind(uuidv7(nowMs), props.workspace_id, stamp.label, stamp.image, props.user_id, msToIso(nowMs), props.workspace_id, MAX_SHOP_STAMPS)
    .run();
  return meta.changes === 1;
}

/** 画像を消す。オーナーは店のすべて、スタッフは自分が登録したものだけ。対象がなければ false */
export async function deleteShopStamp(db: D1Database, props: ProviderProps, id: string, nowMs: number): Promise<boolean> {
  const own = props.provider_role === "owner" ? "" : " AND created_by = ?";
  const { meta } = await db
    .prepare(`UPDATE workspace_stamps SET image = NULL, deleted_at = ? WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL${own}`)
    .bind(msToIso(nowMs), id, props.workspace_id, ...(own ? [props.user_id] : []))
    .run();
  return meta.changes === 1;
}

/** 配信用。URL の id（推測できない値）だけで引く */
export async function shopStampImage(db: D1Database, id: string): Promise<Uint8Array<ArrayBuffer> | null> {
  const row = await db
    .prepare("SELECT image FROM workspace_stamps WHERE id = ? AND image IS NOT NULL")
    .bind(id)
    .first<{ image: number[] }>();
  // D1 は BLOB を数値の配列で返す
  return row ? Uint8Array.from(row.image) : null;
}
