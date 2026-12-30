import type { IdpIdentity, IdpName } from "../auth/idp";
import { isUniqueViolation, sha256Hex } from "../lib/idempotency";
import { uuidv7 } from "../lib/ids";
import type { DomainType } from "../skills";
import { msToIso, nowIso } from "../lib/time";

/** 招待（docs/basic-design.md 4.4.2）。D1 にはトークンの SHA-256（16進）だけを置く。 */
export function inviteTokenHash(token: string): Promise<string> {
  return sha256Hex(token);
}

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface NewInvite {
  workspaceId: string;
  /** 顧客なら null */
  providerRole: "owner" | "staff" | null;
  displayName: string;
  /** 顧客の招待では必須 */
  assignedProviderId: string | null;
  /** 運営者CLIからの発行は null */
  createdBy: string | null;
}

/** 招待を作る文と、一度だけ見せるトークン（32バイトの乱数、docs/detailed-design.md 4.11） */
export async function createInviteStatement(
  db: D1Database,
  invite: NewInvite,
  nowMs: number,
): Promise<{ token: string; expiresAt: string; statement: D1PreparedStatement }> {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const token = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const expiresAt = msToIso(nowMs + INVITE_TTL_MS);
  const statement = db
    .prepare(
      `INSERT INTO invites (token_hash, workspace_id, role, provider_role, display_name, assigned_provider_id,
                            created_by, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      await inviteTokenHash(token),
      invite.workspaceId,
      invite.providerRole ? "provider" : "client",
      invite.providerRole,
      invite.displayName,
      invite.assignedProviderId,
      invite.createdBy,
      expiresAt,
      msToIso(nowMs),
    );
  return { token, expiresAt, statement };
}

export interface OpenInvite {
  role: "client" | "provider";
  display_name: string;
  workspace_id: string;
  workspace_name: string;
  domain_type: DomainType;
}

/**
 * 受諾できる招待の条件。未使用・期限内・店が営業中で、顧客の招待なら担当事業者が有効であること。
 * 表示の前と登録の瞬間の両方で同じ条件を使う。バインドは (token_hash, now) の順。
 */
const OPEN_INVITE = `
  FROM invites i JOIN workspaces w ON w.id = i.workspace_id
 WHERE i.token_hash = ? AND i.used_at IS NULL AND i.expires_at > ? AND w.status = 'active'
   AND (i.role = 'provider' OR EXISTS (
         SELECT 1 FROM users p
          WHERE p.id = i.assigned_provider_id AND p.workspace_id = i.workspace_id
            AND p.role = 'provider' AND p.status = 'active'))`;

export function findOpenInvite(db: D1Database, tokenHash: string): Promise<OpenInvite | null> {
  return db
    .prepare(`SELECT i.role, i.display_name, i.workspace_id, w.name AS workspace_name, w.domain_type ${OPEN_INVITE}`)
    .bind(tokenHash, nowIso())
    .first<OpenInvite>();
}

export type AcceptResult = "accepted" | "invite_unavailable" | "already_registered";

/**
 * 招待を使ってアカウントを作る。招待が使用済みになるのはアカウントができたときだけ。
 * 顧客なら担当（client_profiles）と空の目標（programs 版1、docs/detailed-design.md 2.3）も同時に作る。
 */
export async function acceptInvite(
  db: D1Database,
  params: { tokenHash: string; idp: IdpName; identity: IdpIdentity; consentVersion: string | null },
): Promise<AcceptResult> {
  const { tokenHash, idp, identity, consentVersion } = params;
  const now = nowIso();
  const userId = uuidv7();
  try {
    const [created] = await db.batch([
      // ロールと IdP・同意の組が合わない場合は1件も作らない
      db
        .prepare(
          `INSERT INTO users (id, workspace_id, role, provider_role, idp, idp_sub, display_name, idp_display_name, email,
                              consented_at, consent_version, created_at, updated_at)
           SELECT ?, i.workspace_id, i.role, i.provider_role, ?, ?, i.display_name, ?, ?, ?, ?, ?, ? ${OPEN_INVITE}
              AND i.role = ?`,
        )
        .bind(
          userId,
          idp,
          identity.sub,
          identity.name,
          identity.email,
          consentVersion ? now : null,
          consentVersion,
          now,
          now,
          tokenHash,
          now,
          consentVersion ? "client" : "provider",
        ),
      db
        .prepare(
          `INSERT INTO client_profiles (client_id, workspace_id, assigned_provider_id, created_at, updated_at)
           SELECT u.id, u.workspace_id, i.assigned_provider_id, ?, ?
             FROM users u JOIN invites i ON i.token_hash = ? WHERE u.id = ? AND u.role = 'client'`,
        )
        .bind(now, now, tokenHash, userId),
      db
        .prepare(
          `INSERT INTO programs (id, workspace_id, client_id, version, attributes_json, changed_by, created_at)
           SELECT ?, p.workspace_id, p.client_id, 1, '{}', p.assigned_provider_id, ?
             FROM client_profiles p WHERE p.client_id = ?`,
        )
        .bind(uuidv7(), now, userId),
      db
        .prepare(
          `UPDATE invites SET used_at = ?, used_by = ?
            WHERE token_hash = ? AND EXISTS (SELECT 1 FROM users WHERE id = ?)`,
        )
        .bind(now, userId, tokenHash, userId),
    ]);
    return created!.meta.changes === 1 ? "accepted" : "invite_unavailable";
  } catch (error) {
    if (isUniqueViolation(error)) return "already_registered";
    throw error;
  }
}
