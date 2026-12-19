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
}
