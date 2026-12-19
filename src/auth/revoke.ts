import { authorizationServer } from "./server";

/**
 * 利用者の OAuth グラント・トークンをすべて失効させる（docs/basic-design.md 6.3）。
 * 何度呼んでも同じ結果になる（再送時にも呼ばれる）。
 * KV の失効がほかの拠点に届くまで最大1分ほどかかるため、各ツールは D1 の status も確かめる。
 */
export async function revokeUserGrants(env: Env, userId: string): Promise<void> {
  const oauth = authorizationServer.getOAuthApi(env);
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await oauth.listUserGrants(userId, cursor ? { cursor } : {});
    ids.push(...page.items.map((grant) => grant.id));
    cursor = page.cursor;
  } while (cursor);
  for (const id of ids) await oauth.revokeGrant(id, userId);
}
