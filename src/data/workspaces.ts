import { z } from "zod";
import { uuidv7 } from "../lib/ids";
import { msToIso } from "../lib/time";

/** ワークスペースの設定値（docs/detailed-design.md 2.2）。空文字は「未設定に戻す」として null にする。 */
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => v || null);

export const workspaceFields = {
  name: z.string().trim().min(1).max(100),
  line_url: z.url({ protocol: /^https$/, error: "https:// で始まる URL にしてください" }),
  phone: optionalText(30),
  reception_hours: optionalText(200),
  timezone: z.string().refine(isTimeZone, { error: "タイムゾーン名にしてください（例: Asia/Tokyo）" }),
  inactivity_alert_days: z.coerce.number().int().min(1).max(90),
  skill_addendum: optionalText(2000),
};

export const newWorkspaceSchema = z.object({
  name: workspaceFields.name,
  domain_type: z.enum(["fitness", "english", "beauty_esthetic"]),
  line_url: workspaceFields.line_url,
  phone: workspaceFields.phone.default(null),
  reception_hours: workspaceFields.reception_hours.default(null),
  timezone: workspaceFields.timezone.default("Asia/Tokyo"),
});
export type NewWorkspace = z.infer<typeof newWorkspaceSchema>;

/**
 * ワークスペースを作る文。運営者CLIと、将来のセルフサインアップ（docs/basic-design.md 4.4.4）の両方が、
 * 招待またはオーナーの作成と同じ batch に入れて使う。
 */
export function createWorkspaceStatement(
  db: D1Database,
  input: NewWorkspace,
  nowMs: number,
): { id: string; statement: D1PreparedStatement } {
  const id = uuidv7(nowMs);
  const now = msToIso(nowMs);
  const statement = db
    .prepare(
      `INSERT INTO workspaces (id, name, domain_type, timezone, line_url, phone, reception_hours, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, input.name, input.domain_type, input.timezone, input.line_url, input.phone, input.reception_hours, now, now);
  return { id, statement };
}

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
