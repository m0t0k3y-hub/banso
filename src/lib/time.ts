/** 現在時刻を UTC の ISO 8601（秒精度、末尾 Z）で返す。DB に保存する日時はすべてこの形式。 */
export function nowIso(now: Date = new Date()): string {
  return now.toISOString().replace(/\.\d{3}Z$/, "Z");
}
