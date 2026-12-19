import { Hono } from "hono";
import { resolveDevAuthProps } from "./auth/dev-auth";
import type { AuthProps } from "./auth/props";
import { clientMcpHandler, providerMcpHandler } from "./mcp/handlers";

const app = new Hono<{ Bindings: Env }>();

app.get("/health", (c) => c.json({ status: "ok" }));

/**
 * MCP エンドポイント。認証 → ロール突合（不一致は 403）→ MCP ハンドラーの順に通す。
 * TODO: OAuth（@cloudflare/workers-oauth-provider）実装後は、OAuthProvider が ctx.props を
 * 設定するので、resolveDevAuthProps を外してそちらの props を使う。
 */
const mcpRoutes = [
  { path: "/mcp/client", role: "client", handler: clientMcpHandler },
  { path: "/mcp/provider", role: "provider", handler: providerMcpHandler },
] as const;

for (const route of mcpRoutes) {
  app.all(route.path, async (c) => {
    const props = await resolveDevAuthProps(c.req.raw, c.env);
    if (!props) {
      return c.json({ error: "invalid_token" }, 401, { "WWW-Authenticate": 'Bearer error="invalid_token"' });
    }
    if (props.role !== route.role) {
      return c.json({ error: "forbidden" }, 403);
    }
    return route.handler(c.req.raw, c.env, withProps(c.executionCtx as ExecutionContext, props));
  });
}

/** createMcpHandler は ctx.props を getMcpAuthContext() に渡す。開発用認証の props をそこに載せる。 */
function withProps(ctx: ExecutionContext, props: AuthProps): ExecutionContext {
  return {
    waitUntil: ctx.waitUntil.bind(ctx),
    passThroughOnException: ctx.passThroughOnException.bind(ctx),
    props,
  } as unknown as ExecutionContext;
}

export default app;
