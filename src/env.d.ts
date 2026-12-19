// `wrangler secret put` で登録する値。wrangler.jsonc には書かないため、wrangler types の生成結果に手で足す。
interface __BaseEnv_Env {
  /** confirm_token の HMAC 署名鍵（docs/basic-design.md 4.3.6）。32文字以上のランダムな文字列 */
  CONFIRM_TOKEN_SECRET: string;
}
