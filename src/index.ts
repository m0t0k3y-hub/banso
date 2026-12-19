import { OAuthResourceServer } from "@cloudflare/workers-oauth-provider";
import { Hono } from "hono";
import { type AuthProps, parseAuthProps } from "./auth/props";
import { authRoutes } from "./auth/routes";
import { authorizationServer, ORIGIN, RESOURCES } from "./auth/server";
import { clientMcpHandler, providerMcpHandler } from "./mcp/handlers";

const app = new Hono<{ Bindings: Env }>();

app.get("/health", (c) => c.json({ status: "ok" }));

/**
 * MCP エンドポイント。トークン検証 → ロール突合（不一致は 403）→ MCP ハンドラーの順に通す。
 * 別のエンドポイント向けのトークンは、検証の段階で 401 になる。
 */
const mcpRoutes = [
  { role: "client", handler: clientMcpHandler },
  { role: "provider", handler: providerMcpHandler },
] as const;

for (const { role, handler } of mcpRoutes) {
  const resourceServer = new OAuthResourceServer<Env, AuthProps>({
    resourceMetadata: { resource: RESOURCES[role], authorization_servers: [ORIGIN] },
    validateToken: (env) => (resource, token) => authorizationServer.validateToken(resource, token, env),
    handler: {
      fetch(request, env, ctx) {
        if (parseAuthProps(ctx.props)?.role !== role) return Response.json({ error: "forbidden" }, { status: 403 });
        return handler(request, env, ctx);
      },
    },
  });
  const path = `/mcp/${role}`;
  for (const route of [path, `/.well-known/oauth-protected-resource${path}`]) {
    app.all(route, (c) => resourceServer.fetch(c.req.raw, c.env, c.executionCtx as ExecutionContext));
  }
}

// 認可サーバーのメタデータ・トークン・クライアント登録はライブラリが応答する
for (const route of ["/.well-known/oauth-authorization-server", "/oauth/*"]) {
  app.all(route, (c) => authorizationServer.fetch(c.req.raw, c.env, c.executionCtx as ExecutionContext));
}

app.route("/", authRoutes);

export default app;
