import type { IdpName } from "../auth/idp";
import { type AuthProps, parseAuthProps } from "../auth/props";
import { nowIso } from "../lib/time";
import type { DomainType } from "../skills";

/** 認証に使う列だけを引く */
export interface AuthUser {
  id: string;
  workspace_id: string;
  role: "client" | "provider";
  provider_role: "owner" | "staff" | null;
  status: "active" | "deactivated";
  consent_version: string | null;
}

const COLUMNS = "id, workspace_id, role, provider_role, status, consent_version";

export function findUserById(db: D1Database, id: string): Promise<AuthUser | null> {
  return db.prepare(`SELECT ${COLUMNS} FROM users WHERE id = ?`).bind(id).first<AuthUser>();
}

export function findUserByIdp(db: D1Database, idp: IdpName, sub: string): Promise<AuthUser | null> {
  return db.prepare(`SELECT ${COLUMNS} FROM users WHERE idp = ? AND idp_sub = ?`).bind(idp, sub).first<AuthUser>();
}

export interface Registration {
  workspace_name: string;
  domain_type: DomainType;
  timezone: string;
  deactivated_at: string | null;
}

/** 登録先の店。店の名前は、ログインした本人にだけ見せる */
export function findRegistration(db: D1Database, userId: string): Promise<Registration | null> {
  return db
    .prepare(
      `SELECT w.name AS workspace_name, w.domain_type, w.timezone, u.deactivated_at
         FROM users u JOIN workspaces w ON w.id = u.workspace_id WHERE u.id = ?`,
    )
    .bind(userId)
    .first<Registration>();
}

export function toAuthProps(user: AuthUser): AuthProps {
  const props = parseAuthProps({
    user_id: user.id,
    workspace_id: user.workspace_id,
    role: user.role,
    provider_role: user.provider_role,
  });
  if (!props) throw new Error("users row does not form valid auth props");
  return props;
}

/** 要対応の通知の宛先（docs/detailed-design.md 17章）。Google 側で変わることがあるので、ログインのたびに揃える */
export async function saveProviderEmail(db: D1Database, userId: string, email: string): Promise<void> {
  await db
    .prepare("UPDATE users SET email = ?1, updated_at = ?2 WHERE id = ?3 AND role = 'provider' AND status = 'active' AND email IS NOT ?1")
    .bind(email, nowIso(), userId)
    .run();
}

/** 同意文の改訂後の再同意を記録する（docs/basic-design.md 6.3） */
export async function recordConsent(db: D1Database, userId: string, version: string): Promise<void> {
  const now = nowIso();
  await db
    .prepare(
      "UPDATE users SET consented_at = ?, consent_version = ?, updated_at = ? WHERE id = ? AND role = 'client' AND status = 'active'",
    )
    .bind(now, version, now, userId)
    .run();
}
