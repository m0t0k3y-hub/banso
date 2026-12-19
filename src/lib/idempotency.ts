import { msToIso } from "./time";

/**
 * 書き込み系ツールの冪等化（docs/basic-design.md 4.3.4）。
 *
 * - AI が idempotency_key を渡したら、それを user_id・ツール名と合わせてハッシュしたものをキーにする
 *   （別の利用者が同じキーを使っても、他人の保存済み結果は返らない）。
 * - 渡さなければ、user_id・ツール名・正規化した引数・10分の時間窓からキーを作る。
 * - 保存は業務データの INSERT と同じ batch で行い、全件成功か0件にする（insertStatement）。
 */

const WINDOW_MS = 10 * 60 * 1000;
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

export async function idempotencyKey(
  userId: string,
  toolName: string,
  args: Record<string, unknown>,
  nowMs: number,
): Promise<string> {
  const { idempotency_key: provided, ...rest } = args;
  const material =
    typeof provided === "string" && provided.length > 0
      ? ["key", userId, toolName, provided]
      : ["auto", userId, toolName, canonicalJson(rest), String(Math.floor(nowMs / WINDOW_MS))];
  return sha256Hex(material.join("\u0000"));
}

/** 24時間以内に同じキーで保存された結果があれば返す */
export async function findStoredResult<T>(
  db: D1Database,
  key: string,
  userId: string,
  nowMs: number,
): Promise<T | null> {
  const row = await db
    .prepare("SELECT result_json FROM idempotency_keys WHERE key = ? AND user_id = ? AND created_at >= ?")
    .bind(key, userId, msToIso(nowMs - IDEMPOTENCY_TTL_MS))
    .first<{ result_json: string }>();
  return row ? (JSON.parse(row.result_json) as T) : null;
}

/**
 * 結果を保存する文。業務データの書き込みと同じ batch に入れる。
 * Cron で消される前の期限切れ行が残っていても衝突しないよう、先に消す文も返す。
 */
export function storeStatements(
  db: D1Database,
  key: string,
  userId: string,
  toolName: string,
  result: unknown,
  nowMs: number,
): D1PreparedStatement[] {
  return [
    db
      .prepare("DELETE FROM idempotency_keys WHERE key = ? AND created_at < ?")
      .bind(key, msToIso(nowMs - IDEMPOTENCY_TTL_MS)),
    db
      .prepare("INSERT INTO idempotency_keys (key, user_id, tool_name, result_json, created_at) VALUES (?, ?, ?, ?, ?)")
      .bind(key, userId, toolName, JSON.stringify(result), msToIso(nowMs)),
  ];
}

export function isUniqueViolation(error: unknown): boolean {
  return error instanceof Error && /UNIQUE constraint failed/i.test(error.message);
}

/** キーの順序を揃えた JSON（同じ内容なら同じ文字列になる） */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * 業務の書き込みと結果の保存を1つの batch で行う。
 * 同じキーの同時再送で先を越されていたら、先に保存された結果を返す。それ以外の一意制約違反はそのまま投げる。
 */
export async function commitWithResult<T>(
  db: D1Database,
  statements: D1PreparedStatement[],
  stored: { key: string; userId: string; toolName: string; result: T },
  nowMs: number,
): Promise<T> {
  const { key, userId, toolName, result } = stored;
  try {
    await db.batch([...statements, ...storeStatements(db, key, userId, toolName, result, nowMs)]);
    return result;
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    const raced = await findStoredResult<T>(db, key, userId, nowMs);
    if (raced) return raced;
    throw error;
  }
}
