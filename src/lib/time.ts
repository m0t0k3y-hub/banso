/** 現在時刻を UTC の ISO 8601（秒精度、末尾 Z）で返す。DB に保存する日時はすべてこの形式。 */
export function nowIso(now: Date = new Date()): string {
  return now.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** エポックミリ秒を DB 保存形式（UTC・秒精度）にする */
export function msToIso(ms: number): string {
  return nowIso(new Date(ms));
}

interface WallTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function wallTimeIn(ms: number, timeZone: string): WallTime {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(ms));
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value);
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour"),
    minute: get("minute"),
    second: get("second"),
  };
}

/** その時点でのタイムゾーンの UTC からのずれ（ミリ秒。東京なら +9時間） */
function offsetMs(ms: number, timeZone: string): number {
  const w = wallTimeIn(ms, timeZone);
  return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second) - Math.floor(ms / 1000) * 1000;
}

/** タイムゾーンの壁時計の時刻を UTC のエポックミリ秒にする（夏時間の切り替わりも1回補正する） */
export function wallTimeToUtcMs(w: WallTime, timeZone: string): number {
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  let ms = asUtc - offsetMs(asUtc, timeZone);
  const corrected = asUtc - offsetMs(ms, timeZone);
  if (corrected !== ms) ms = corrected;
  return ms;
}

/** その時点の、タイムゾーンでの日付（YYYY-MM-DD） */
export function localDate(ms: number, timeZone: string): string {
  const w = wallTimeIn(ms, timeZone);
  return `${w.year}-${pad(w.month)}-${pad(w.day)}`;
}

/** その時点の、タイムゾーンでの日時（YYYY-MM-DD HH:mm）。利用者に見せる文に使う */
export function localDateTime(ms: number, timeZone: string): string {
  const w = wallTimeIn(ms, timeZone);
  return `${localDate(ms, timeZone)} ${pad(w.hour)}:${pad(w.minute)}`;
}

/** YYYY-MM-DD に日数を足す */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** タイムゾーンでの日付 date の 0:00 を UTC のエポックミリ秒で返す */
export function startOfLocalDayMs(date: string, timeZone: string): number {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  return wallTimeToUtcMs({ year, month, day, hour: 0, minute: 0, second: 0 }, timeZone);
}

const DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|z|[+-]\d{2}:?\d{2})?$/;

/**
 * AI から受け取った日時を解釈する（docs/detailed-design.md 1章）。
 * タイムゾーン付きならその時刻、なければワークスペースのタイムゾーンの時刻として扱う。
 * 解釈できなければ null（日付だけの文字列も null）。
 */
export function parseClientDateTime(input: string, timeZone: string): number | null {
  const m = DATETIME_RE.exec(input.trim());
  if (!m) return null;
  const w: WallTime = {
    year: Number(m[1]),
    month: Number(m[2]),
    day: Number(m[3]),
    hour: Number(m[4]),
    minute: Number(m[5]),
    second: Number(m[6] ?? 0),
  };
  // 2月30日・25時などを弾く
  const check = new Date(Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second));
  if (
    check.getUTCFullYear() !== w.year ||
    check.getUTCMonth() !== w.month - 1 ||
    check.getUTCDate() !== w.day ||
    check.getUTCHours() !== w.hour ||
    check.getUTCMinutes() !== w.minute ||
    check.getUTCSeconds() !== w.second
  ) {
    return null;
  }

  const zone = m[7];
  if (!zone) return wallTimeToUtcMs(w, timeZone);
  const asUtc = check.getTime();
  if (zone === "Z" || zone === "z") return asUtc;
  const sign = zone.startsWith("-") ? -1 : 1;
  const digits = zone.slice(1).replace(":", "");
  const offset = sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4))) * 60_000;
  return asUtc - offset;
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 実在する日付の YYYY-MM-DD か */
export function isCalendarDate(value: string): boolean {
  return DATE_RE.test(value) && addDays(value, 0) === value;
}

/**
 * 期間の指定（from / to）を解釈する。日付（YYYY-MM-DD）または ISO 8601 の日時を受け付け、
 * タイムゾーンのない値はワークスペースの時刻として扱う。
 * - "start"（from）: 日付ならその日の 0:00、日時ならその時刻。範囲に含む。
 * - "end"（to）: 日付ならその日の終わりまで、日時ならその時刻まで含む。
 * 戻り値は範囲の境界（start は含む、end は含まない）の UTC エポックミリ秒。解釈できなければ null。
 */
export function parseRangeBound(input: string, timeZone: string, edge: "start" | "end"): number | null {
  const trimmed = input.trim();
  const m = DATE_RE.exec(trimmed);
  if (m) {
    const date = `${m[1]}-${m[2]}-${m[3]}`;
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const check = new Date(Date.UTC(y, mo - 1, d));
    if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
    return startOfLocalDayMs(edge === "start" ? date : addDays(date, 1), timeZone);
  }
  const ms = parseClientDateTime(trimmed, timeZone);
  if (ms === null) return null;
  // 保存は秒精度なので、end はその秒を含むよう1秒先を境界にする
  return edge === "start" ? Math.ceil(ms / 1000) * 1000 : Math.floor(ms / 1000) * 1000 + 1000;
}
