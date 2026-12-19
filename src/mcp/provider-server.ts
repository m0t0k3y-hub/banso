import { McpServer } from "@modelcontextprotocol/server";
import type { ProviderProps } from "../auth/props";
import { commonSkills } from "../skills";
import { registerGetClientDetail } from "../tools/get_client_detail";
import { registerListClientsStatus } from "../tools/list_clients_status";
import { SERVER_VERSION } from "../version";

/**
 * 事業者用 MCP サーバー（POST /mcp/provider）。リクエストごとに新しいインスタンスを作る（ステートレス）。
 */
export function createProviderServer(props: ProviderProps, env: Env): McpServer {
  const server = new McpServer(
    { name: "banso-provider", version: SERVER_VERSION },
    { instructions: commonSkills.provider.text, capabilities: { tools: { listChanged: false } } },
  );
  registerProviderTools(server, props, env);
  return server;
}

/**
 * 事業者用ツール（docs/detailed-design.md 4.7〜4.13）。登録順 = tools/list の順。
 * スコープ: staff は `assigned_provider_id = props.user_id`、owner は `workspace_id = props.workspace_id` のみ（docs/basic-design.md 6.1）。
 * provider_role は props からのみ取得する。
 *
 * TODO: update_client_program（4.9）
 * TODO: set_timed_message（4.10）
 * TODO: create_invite（4.11）
 * TODO: end_client_contract（4.12）
 * TODO: reassign_client（4.13・オーナーのみ）
 */
function registerProviderTools(server: McpServer, props: ProviderProps, env: Env): void {
  registerListClientsStatus(server, props, env.DB);
  registerGetClientDetail(server, props, env.DB);
}
