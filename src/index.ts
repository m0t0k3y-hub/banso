import { OAuthResourceServer } from "@cloudflare/workers-oauth-provider";
import { Hono } from "hono";
import { type AuthProps, parseAuthProps } from "./auth/props";
import { authRoutes } from "./auth/routes";
import { authorizationServer, ORIGIN, RESOURCES } from "./auth/server";
import { messagePage } from "./auth/pages";
import { runScheduledJobs } from "./cron";
import { countResponse } from "./lib/monitor";
import { RETRY_AFTER_SEC, withinImageLimit, withinIpLimit, withinUserLimit } from "./lib/rate-limit";
import { clientMcpHandler, providerMcpHandler } from "./mcp/handlers";
import { stampRoutes } from "./stamp-routes";
import { STAMP_IMAGE_PATH } from "./stamps";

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
      async fetch(request, env, ctx) {
        const props = parseAuthProps(ctx.props);
        if (props?.role !== role) return Response.json({ error: "forbidden" }, { status: 403 });
        if (!(await withinUserLimit(env, props.user_id))) return tooManyRequests();
        return handler(request, env, ctx);
      },
    },
  });
  const path = `/mcp/${role}`;
  for (const route of [path, `/.well-known/oauth-protected-resource${path}`]) {
    app.all(route, (c) => resourceServer.fetch(c.req.raw, c.env, c.executionCtx as ExecutionContext));
  }
}

// ログイン前のリクエストは IP アドレス単位で制限する（docs/detailed-design.md 5章）
for (const route of ["/oauth/*", "/authorize", "/callback/*", "/invite/*", "/consent", "/stamps/manage/*"]) {
  app.use(route, async (c, next) => {
    if (await withinIpLimit(c.env, c.req.raw)) return next();
    if (route === "/oauth/*") return tooManyRequests();
    return messagePage("アクセスが集中しています", "1分ほど待ってから、もう一度お試しください。", {
      status: 429,
      headers: new Headers({ "Retry-After": String(RETRY_AFTER_SEC) }),
    });
  });
}

app.use(`${STAMP_IMAGE_PATH}/*`, async (c, next) => ((await withinImageLimit(c.env, c.req.raw)) ? next() : tooManyRequests()));

// 認可サーバーのメタデータ・トークン・クライアント登録はライブラリが応答する
for (const route of ["/.well-known/oauth-authorization-server", "/oauth/*"]) {
  app.all(route, (c) => authorizationServer.fetch(c.req.raw, c.env, c.executionCtx as ExecutionContext));
}

app.route("/", stampRoutes);
app.route("/", authRoutes);

function tooManyRequests(): Response {
  return Response.json({ error: "too_many_requests" }, { status: 429, headers: { "Retry-After": String(RETRY_AFTER_SEC) } });
}

export default {
  async fetch(request, env, ctx) {
    const response = await app.fetch(request, env, ctx);
    countResponse(request, response.status);
    return response;
  },
  scheduled: (controller, env) => runScheduledJobs(env, controller.scheduledTime),
} satisfies ExportedHandler<Env>;
