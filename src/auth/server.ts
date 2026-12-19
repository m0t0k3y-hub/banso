import { OAuthAuthorizationServer, OAuthError } from "@cloudflare/workers-oauth-provider";
import { env as workerEnv } from "cloudflare:workers";
import { findUserById, toAuthProps } from "../data/users";
import type { IdpName } from "./idp";
import type { AuthProps } from "./props";

/**
 * 認可サーバー（docs/basic-design.md 4.1・4.4.1）。認可状態は KV（OAUTH_KV）だけに置く。
 * 公開 URL はデプロイごとに固定なので、リクエストの Host からではなく PUBLIC_ORIGIN から決める。
 */
export const ORIGIN = new URL(workerEnv.PUBLIC_ORIGIN).origin;

/** トークンの宛先（resource）。顧客用と事業者用のトークンは互いに使えない。 */
export const RESOURCES = {
  client: `${ORIGIN}/mcp/client`,
  provider: `${ORIGIN}/mcp/provider`,
} as const satisfies Record<AuthProps["role"], string>;

/** 顧客は LINE、事業者は Google（users の CHECK 制約でも強制している） */
export const IDP_OF_ROLE = { client: "line", provider: "google" } as const satisfies Record<AuthProps["role"], IdpName>;

export function roleOfResource(resource: string | undefined): AuthProps["role"] | null {
  if (resource === RESOURCES.client) return "client";
  if (resource === RESOURCES.provider) return "provider";
  return null;
}

/** 付与しうるスコープ。操作ごとの権限はロールで決まるため、MCP 独自のスコープは設けない。 */
export const SCOPES_SUPPORTED = ["offline_access"];

export const authorizationServer = new OAuthAuthorizationServer<Env>({
  issuer: ORIGIN,
  resources: Object.values(RESOURCES),
  scopesSupported: SCOPES_SUPPORTED,
  // CIMD を優先し、DCR は後方互換のため併用する（docs/basic-design.md 4.1）
  clientIdMetadataDocumentEnabled: true,
  clientRegistrationEndpoint: "/oauth/register",
  /**
   * コード交換と更新のたびに D1 の現在の利用者から props を作り直す。
   * 無効化済みなら invalid_grant（ライブラリがグラントも失効させる）。
   */
  tokenExchangeCallback: async ({ userId, env }) => {
    const user = await findUserById(env.DB, userId);
    if (!user || user.status !== "active") {
      throw new OAuthError("invalid_grant", { description: "The account is no longer active" });
    }
    return { newProps: toAuthProps(user) };
  },
  // 既定の警告は説明文まで出すため、種別だけをログに残す（docs/basic-design.md 6.7）
  onError: ({ code, status }) => {
    console.warn(JSON.stringify({ event: "oauth_error", error_type: code, status }));
  },
});
