import { McpServer } from "@modelcontextprotocol/server";
import type { ClientProps } from "../auth/props";
import { commonSkills } from "../skills";
import { registerConfirmDirectNotes } from "../tools/confirm_direct_notes";
import { registerGetContactGuide } from "../tools/get_contact_guide";
import { registerGetDailyBriefing } from "../tools/get_daily_briefing";
import { registerGetMyRecords } from "../tools/get_my_records";
import { registerRecordDailyActivity } from "../tools/record_daily_activity";
import { registerRequestWithdrawal } from "../tools/request_withdrawal";
import { registerDirectNotesUi } from "../ui/direct-notes";
import { SERVER_VERSION } from "../version";

/**
 * 顧客用 MCP サーバー（POST /mcp/client）。リクエストごとに新しいインスタンスを作る（ステートレス）。
 * 共通層SKILLは server/discover の instructions として返す（docs/basic-design.md 6.2）。
 */
export function createClientServer(props: ClientProps, env: Env): McpServer {
  const server = new McpServer(
    { name: "banso-client", version: SERVER_VERSION },
    { instructions: commonSkills.client.text, capabilities: { tools: { listChanged: false } } },
  );
  registerClientTools(server, props, env);
  registerDirectNotesUi(server);
  return server;
}

/**
 * 顧客用ツール（docs/detailed-design.md 4.2〜4.6・4.19）。登録順 = tools/list の順。
 * すべてのクエリに `workspace_id = props.workspace_id AND client_id = props.user_id` を付ける（docs/basic-design.md 6.1）。
 */
function registerClientTools(server: McpServer, props: ClientProps, env: Env): void {
  registerGetDailyBriefing(server, props, env.DB);
  registerConfirmDirectNotes(server, props, env.DB);
  registerRecordDailyActivity(server, props, env.DB);
  registerGetContactGuide(server, props, env.DB);
  registerGetMyRecords(server, props, env.DB);
  registerRequestWithdrawal(server, props, env);
}
