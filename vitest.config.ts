import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        // IdP の資格情報は架空の値（IdP への通信はテスト内で差し替える）
        bindings: {
          PUBLIC_ORIGIN: "http://localhost",
          LINE_CHANNEL_ID: "test-line-id",
          LINE_CHANNEL_SECRET: "test-line-secret",
          GOOGLE_CLIENT_ID: "test-google-id",
          GOOGLE_CLIENT_SECRET: "test-google-secret",
          CONFIRM_TOKEN_SECRET: "test-secret-test-secret-test-secret",
          ALERT_EMAIL_FROM: "alerts@example.com",
          ALERT_EMAIL_TO: "operator@example.com",
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
        },
      },
    })),
  ],
  test: {
    setupFiles: ["./test/apply-migrations.ts"],
  },
});
