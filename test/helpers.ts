import { exports } from "cloudflare:workers";
import { env } from "cloudflare:workers";
import { base64url } from "../src/auth/idp";
import { authorizationServer } from "../src/auth/server";
import { findUserById, toAuthProps } from "../src/data/users";
import { uuidv7 } from "../src/lib/ids";
import { nowIso } from "../src/lib/time";

export interface Seed {
  workspaceId: string;
  ownerId: string;
  clientId: string;
}

/** ワークスペース・オーナー事業者・顧客を1件ずつ作る */
export async function seed(): Promise<Seed> {
  const now = nowIso();
  const workspaceId = uuidv7();
  const ownerId = uuidv7();
  const clientId = uuidv7();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO workspaces (id, name, domain_type, line_url, created_at, updated_at) VALUES (?, ?, 'fitness', 'https://lin.ee/example', ?, ?)",
    ).bind(workspaceId, "テストジム", now, now),
    env.DB.prepare(
      "INSERT INTO users (id, workspace_id, role, provider_role, idp, idp_sub, display_name, created_at, updated_at) VALUES (?, ?, 'provider', 'owner', 'google', ?, '田中 健', ?, ?)",
    ).bind(ownerId, workspaceId, `google-${ownerId}`, now, now),
    env.DB.prepare(
      "INSERT INTO users (id, workspace_id, role, idp, idp_sub, display_name, consented_at, consent_version, created_at, updated_at) VALUES (?, ?, 'client', 'line', ?, '佐藤 花子', ?, 'v1', ?, ?)",
    ).bind(clientId, workspaceId, `line-${clientId}`, now, now, now),
    env.DB.prepare(
      "INSERT INTO client_profiles (client_id, workspace_id, assigned_provider_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    ).bind(clientId, workspaceId, ownerId, now, now),
  ]);
  return { workspaceId, ownerId, clientId };
}

const CODE_VERIFIER = "test-verifier-test-verifier-test-verifier-test";
const REDIRECT_URI = "https://ai.example/callback";
const tokens = new Map<string, string>();

/** MCP クライアントを登録し、許可済みの認可コードを作る（画面を通る流れは oauth.test.ts で確かめる） */
export async function grantCode(path: string, userId: string): Promise<{ clientId: string; code: string }> {
  const oauth = authorizationServer.getOAuthApi(env);
  const client = await oauth.createClient({
    clientName: "テスト用AI",
    redirectUris: [REDIRECT_URI],
    tokenEndpointAuthMethod: "none",
  });
  const { redirectTo } = await oauth.completeAuthorization({
    request: {
      responseType: "code",
      clientId: client.clientId,
      redirectUri: REDIRECT_URI,
      scope: [],
      state: "s",
      codeChallenge: await s256(CODE_VERIFIER),
      codeChallengeMethod: "S256",
      resource: `http://localhost${path}`,
    },
    userId,
    metadata: {},
    scope: [],
    props: toAuthProps((await findUserById(env.DB, userId))!),
  });
  return { clientId: client.clientId, code: new URL(redirectTo).searchParams.get("code")! };
}

export function postToken(params: Record<string, string>): Promise<Response> {
  return exports.default.fetch(
    new Request("http://localhost/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Host: "localhost" },
      body: new URLSearchParams(params).toString(),
    }),
  );
}

export function exchangeCode(clientId: string, code: string, verifier = CODE_VERIFIER): Promise<Response> {
  return postToken({
    grant_type: "authorization_code",
    client_id: clientId,
    code,
    redirect_uri: REDIRECT_URI,
    code_verifier: verifier,
  });
}

/** path のエンドポイント用のアクセストークン。利用者ごとに使い回す */
export async function accessToken(path: string, userId: string): Promise<string> {
  const key = `${path} ${userId}`;
  let token = tokens.get(key);
  if (!token) {
    const { clientId, code } = await grantCode(path, userId);
    const res = await exchangeCode(clientId, code);
    if (res.status !== 200) throw new Error(`token request failed: ${await res.text()}`);
    token = ((await res.json()) as { access_token: string }).access_token;
    tokens.set(key, token);
  }
  return token;
}

export async function s256(value: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
}

export const MODERN_PROTOCOL_VERSION = "2026-07-28";
export const LEGACY_PROTOCOL_VERSION = "2025-11-25";

/** 2026-07-28 版（ステートレス）の JSON-RPC リクエストを1回送る */
export async function mcpModern(
  path: string,
  userId: string | null,
  method: string,
  params: Record<string, unknown> = {},
  name?: string,
  clientCapabilities: Record<string, unknown> = {},
): Promise<Response> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": MODERN_PROTOCOL_VERSION,
    "Mcp-Method": method,
    Host: "localhost",
  };
  if (name) headers["Mcp-Name"] = name;
  if (userId) headers.Authorization = `Bearer ${await accessToken(path, userId)}`;
  const body = {
    jsonrpc: "2.0",
    id: 1,
    method,
    params: {
      ...params,
      _meta: {
        "io.modelcontextprotocol/protocolVersion": MODERN_PROTOCOL_VERSION,
        "io.modelcontextprotocol/clientCapabilities": clientCapabilities,
        "io.modelcontextprotocol/clientInfo": { name: "test", version: "0.0.0" },
      },
    },
  };
  return exports.default.fetch(
    new Request(`http://localhost${path}`, { method: "POST", headers, body: JSON.stringify(body) }),
  );
}

/** 2025-11-25 以前のクライアント（initialize）を想定したリクエスト */
export async function mcpLegacyInitialize(path: string, userId: string): Promise<Response> {
  return exports.default.fetch(
    new Request(`http://localhost${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${await accessToken(path, userId)}`,
        Host: "localhost",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: LEGACY_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "legacy-test", version: "0.0.0" },
        },
      }),
    }),
  );
}

/** 同じワークスペースに顧客をもう1人作る */
export async function addClient(workspaceId: string, providerId: string, displayName = "鈴木 一郎"): Promise<string> {
  const now = nowIso();
  const clientId = uuidv7();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO users (id, workspace_id, role, idp, idp_sub, display_name, consented_at, consent_version, created_at, updated_at) VALUES (?, ?, 'client', 'line', ?, ?, ?, 'v1', ?, ?)",
    ).bind(clientId, workspaceId, `line-${clientId}`, displayName, now, now, now),
    env.DB.prepare(
      "INSERT INTO client_profiles (client_id, workspace_id, assigned_provider_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    ).bind(clientId, workspaceId, providerId, now, now),
  ]);
  return clientId;
}

export interface ToolCallResult<T = Record<string, unknown>> {
  isError?: boolean;
  structuredContent: T;
  content: { type: string; text: string }[];
}

/** tools/call を送り、ツール結果を返す（HTTP 200 であることも確かめる） */
export async function callTool<T = Record<string, unknown>>(
  path: string,
  userId: string,
  name: string,
  args: Record<string, unknown> = {},
): Promise<ToolCallResult<T>> {
  const res = await mcpModern(path, userId, "tools/call", { name, arguments: args }, name);
  if (res.status !== 200) throw new Error(`tools/call ${name} returned HTTP ${res.status}: ${await res.text()}`);
  const body = (await res.json()) as { result?: ToolCallResult<T>; error?: unknown };
  if (!body.result) throw new Error(`tools/call ${name} returned JSON-RPC error: ${JSON.stringify(body.error)}`);
  return body.result;
}

/** IP アドレス単位のレート制限に、ほかのテストの分で当たらないようにする */
export function randomIp(): string {
  return `10.${[...crypto.getRandomValues(new Uint8Array(3))].join(".")}`;
}
