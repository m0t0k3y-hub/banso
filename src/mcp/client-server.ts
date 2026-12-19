import { McpServer } from "@modelcontextprotocol/server";
import type { ClientProps } from "../auth/props";
import { commonSkills } from "../skills";
import { SERVER_VERSION } from "../version";

/**
 * 顧客用 MCP サーバー（POST /mcp/client）。リクエストごとに新しいインスタンスを作る（ステートレス）。
 * 共通層SKILLは server/discover の instructions として返す（docs/basic-design.md 6.2）。
 */
export function createClientServer(props: ClientProps): McpServer {
  const server = new McpServer(
    { name: "banso-client", version: SERVER_VERSION },
    { instructions: commonSkills.client.text, capabilities: { tools: { listChanged: false } } },
  );
  registerClientTools(server, props);
  return server;
}

/**
 * 顧客用ツール（docs/detailed-design.md 4.2〜4.6）。登録順 = tools/list の順。
 * すべてのクエリに `workspace_id = props.workspace_id AND client_id = props.user_id` を付ける（docs/basic-design.md 6.1）。
 *
 * TODO: get_daily_briefing（4.2）
 * TODO: record_daily_activity（4.3）
 * TODO: get_contact_guide（4.4）
 * TODO: get_my_records（4.5）
 * TODO: request_withdrawal（4.6）
 */
function registerClientTools(_server: McpServer, _props: ClientProps): void {}
