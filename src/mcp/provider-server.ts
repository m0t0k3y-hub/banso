import { McpServer } from "@modelcontextprotocol/server";
import type { ProviderProps } from "../auth/props";
import { commonSkills } from "../skills";
import { registerAssignGuidancePolicy } from "../tools/assign_guidance_policy";
import { registerChangePlanStatus } from "../tools/change_plan_status";
import { registerCreateInvite } from "../tools/create_invite";
import { registerEndClientContract } from "../tools/end_client_contract";
import { registerGetClientDetail } from "../tools/get_client_detail";
import { registerGetClientPlan } from "../tools/get_client_plan";
import { registerListClientsStatus } from "../tools/list_clients_status";
import { registerListGuidancePolicies } from "../tools/list_guidance_policies";
import { registerListStamps } from "../tools/list_stamps";
import { registerManageGuidancePolicy } from "../tools/manage_guidance_policy";
import { registerReassignClient } from "../tools/reassign_client";
import { registerSaveClientPlan } from "../tools/save_client_plan";
import { registerSetPlanWeek } from "../tools/set_plan_week";
import { registerSetTimedMessage } from "../tools/set_timed_message";
import { registerUpdateClientProgram } from "../tools/update_client_program";
import { registerDirectNotesUi } from "../ui/direct-notes";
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
  // 伝言を登録する前の確認を、顧客に届くのと同じカードで見せる
  registerDirectNotesUi(server);
  return server;
}

/**
 * 事業者用ツール（docs/detailed-design.md 4.7〜4.18・4.20〜4.23）。登録順 = tools/list の順。
 * スコープ: staff は `assigned_provider_id = props.user_id`、owner は `workspace_id = props.workspace_id` のみ（docs/basic-design.md 6.1）。
 * provider_role は props からのみ取得する。
 */
function registerProviderTools(server: McpServer, props: ProviderProps, env: Env): void {
  registerListClientsStatus(server, props, env.DB);
  registerGetClientDetail(server, props, env.DB);
  registerUpdateClientProgram(server, props, env);
  registerGetClientPlan(server, props, env.DB);
  registerSaveClientPlan(server, props, env);
  registerSetPlanWeek(server, props, env);
  registerChangePlanStatus(server, props, env);
  registerSetTimedMessage(server, props, env);
  registerListStamps(server, props, env);
  registerListGuidancePolicies(server, props, env.DB);
  registerManageGuidancePolicy(server, props, env);
  registerAssignGuidancePolicy(server, props, env);
  registerCreateInvite(server, props, env.DB);
  registerEndClientContract(server, props, env);
  registerReassignClient(server, props, env);
}
