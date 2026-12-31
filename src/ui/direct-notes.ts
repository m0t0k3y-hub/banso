import type { McpServer } from "@modelcontextprotocol/server";
import { ORIGIN } from "../auth/server";
import html from "./direct-notes.html";

/**
 * 担当事業者からの伝言を原文のまま表示する画面（MCP Apps、docs/detailed-design.md 12章）。
 * 顧客側は get_daily_briefing の結果を、事業者側は set_timed_message の登録前の確認を、同じカードで表示する。
 * 対応していないAIアプリでは、結果の文章（引用）で伝える。
 * 中身を変えたら URI の版も上げる（AIアプリが画面をキャッシュするため）。
 */
export const DIRECT_NOTES_UI_URI = "ui://banso/direct-notes-v4.html";
export const MCP_APP_MIME_TYPE = "text/html;profile=mcp-app";

/** 読み込めるのは、お店のスタンプ画像（自分のサーバー）だけ。通信と埋め込みは一切許さない */
const UI_META = { ui: { csp: { connectDomains: [], resourceDomains: [ORIGIN], frameDomains: [] }, prefersBorder: false } };

const CLIENT_CAPABILITIES_META_KEY = "io.modelcontextprotocol/clientCapabilities";
const UI_EXTENSION = "io.modelcontextprotocol/ui";

/**
 * AIアプリが MCP Apps の画面を表示できるか。2026-07-28 のリクエストは、毎回 _meta に自分の能力を載せてくる
 * （SDK はそれを ctx.mcpReq.envelope に取り出す）。
 * 能力が分からない（旧方式のクライアントなど）ときは、表示できないものとして扱う。
 */
export function hostRendersApps(envelope: unknown): boolean {
  const caps = (envelope as Record<string, unknown> | undefined)?.[CLIENT_CAPABILITIES_META_KEY] as
    | { extensions?: Record<string, { mimeTypes?: unknown } | undefined> }
    | undefined;
  const mimeTypes = caps?.extensions?.[UI_EXTENSION]?.mimeTypes;
  return Array.isArray(mimeTypes) && mimeTypes.includes(MCP_APP_MIME_TYPE);
}

export function registerDirectNotesUi(server: McpServer): void {
  server.registerResource(
    "direct-notes",
    DIRECT_NOTES_UI_URI,
    { title: "担当者からの伝言", mimeType: MCP_APP_MIME_TYPE, _meta: UI_META },
    () => ({ contents: [{ uri: DIRECT_NOTES_UI_URI, mimeType: MCP_APP_MIME_TYPE, text: html, _meta: UI_META }] }),
  );
}
