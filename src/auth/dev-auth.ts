import type { AuthProps } from "./props";

/**
 * ローカル開発・テスト専用の認証代替。
 * DEV_AUTH="true" のときだけ、`X-Dev-User-Id` ヘッダーの利用者を D1 から引いて props を作る。
 * OAuth（@cloudflare/workers-oauth-provider）を実装したら、このファイルごと削除する。
 */
export async function resolveDevAuthProps(request: Request, env: Env): Promise<AuthProps | null> {
  if (env.DEV_AUTH !== "true") return null;
  const userId = request.headers.get("X-Dev-User-Id");
  if (!userId) return null;

  const row = await env.DB.prepare(
    "SELECT id, workspace_id, role, provider_role FROM users WHERE id = ? AND status = 'active'",
  )
    .bind(userId)
    .first<{ id: string; workspace_id: string; role: "client" | "provider"; provider_role: "owner" | "staff" | null }>();
  if (!row) return null;

  return {
    user_id: row.id,
    workspace_id: row.workspace_id,
    role: row.role,
    provider_role: row.provider_role,
  };
}
