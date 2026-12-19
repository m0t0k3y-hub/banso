import { createMcpHandler, getMcpAuthContext } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { type ClientProps, type ProviderProps, parseAuthProps } from "../auth/props";
import { ORIGIN } from "../auth/server";
import { createClientServer } from "./client-server";
import { createProviderServer } from "./provider-server";

/**
 * 認証済み props を取り出す。ルーター（src/index.ts）でロールを検査済みの前提だが、
 * ファクトリでも再検査して、取り違えたら必ず失敗させる。
 */
function requireProps<R extends "client" | "provider">(role: R) {
  const props = parseAuthProps(getMcpAuthContext()?.props);
  if (!props || props.role !== role) throw new Error(`MCP factory reached without ${role} auth`);
  return props;
}

const commonOptions = {
  // 公開ホスト以外の Host を拒否する（DNSリバインディング対策、docs/basic-design.md 4.3.2）
  allowedHostnames: [new URL(ORIGIN).hostname] as string[],
  // 2025-11-25 以前のクライアントもセッションなしで受け付ける（docs/basic-design.md 4.1）
  legacy: "stateless",
  // サーバー処理は D1 の読み書きだけなので単一 JSON 応答（docs/basic-design.md 4.3.1）
  responseMode: "json",
  // Origin の検査はルーター側では行わない。ブラウザ以外（ChatGPT / Claude）からは Origin が来ない。
} as const;

export const clientMcpHandler = createMcpHandler(
  () => createClientServer(requireProps("client") as ClientProps, env),
  { ...commonOptions, route: "/mcp/client" },
);

export const providerMcpHandler = createMcpHandler(
  () => createProviderServer(requireProps("provider") as ProviderProps, env),
  { ...commonOptions, route: "/mcp/provider" },
);
