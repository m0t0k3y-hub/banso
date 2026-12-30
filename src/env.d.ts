// `wrangler secret put` で登録する値。wrangler.jsonc には書かないため、wrangler types の生成結果に手で足す。
interface __BaseEnv_Env {
  /** confirm_token の HMAC 署名鍵（docs/basic-design.md 4.3.6）。32文字以上のランダムな文字列 */
  CONFIRM_TOKEN_SECRET: string;
  /** LINEログインのチャネルID・チャネルシークレット（顧客の本人確認、docs/basic-design.md 4.4.1） */
  LINE_CHANNEL_ID: string;
  LINE_CHANNEL_SECRET: string;
  /** Google の OAuth クライアントID・シークレット（事業者の本人確認） */
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  /** 通知メールの差出人と、運営者の宛先（docs/basic-design.md 6.7）。差出人が未登録のあいだ、要対応の通知は送らない */
  ALERT_EMAIL_FROM: string;
  ALERT_EMAIL_TO: string;
}
