/**
 * 利用者の OAuth グラント・トークンをすべて失効させる（docs/basic-design.md 6.3）。
 * 何度呼んでも同じ結果になるように実装する（再送時にも呼ばれる）。
 *
 * TODO: まだ何もしない。OAuth（@cloudflare/workers-oauth-provider）の実装時に、KV のグラントの失効をここにつなぐ。
 * それまでも、無効化した顧客は認証（dev-auth）と loadClientContext が status = 'active' を見て拒否する。
 */
export async function revokeUserGrants(_env: Env, _userId: string): Promise<void> {}
