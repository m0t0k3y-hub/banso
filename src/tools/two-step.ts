import type { ProviderProps } from "../auth/props";
import { type ConfirmScope, issueConfirmToken, verifyConfirmToken } from "../lib/confirm-token";
import { canonicalJson, findStoredResult, idempotencyKey } from "../lib/idempotency";

/**
 * 事業者ツールの2段階確認（docs/basic-design.md 4.3.6）。
 *
 * state には、確認文の前提になった現在の状態（目標の版、対象顧客の集合など）を入れる。署名の対象になるので、
 * 確認のあとで状態が変わっていれば2回目は CONFIRM_INVALID になり、古い確認文のまま実行されない。
 */
export interface TwoStepCall {
  env: Env;
  props: ProviderProps;
  toolName: string;
  args: Record<string, unknown> & { confirm_token?: string };
  nowMs: number;
}

/**
 * 2回目の冪等キー。confirm_token と引数の両方から作るので、引数を変えた再送には保存済みの結果を返さない。
 * 実行後は state が変わってトークンの検証に通らなくなるため、検証より先に保存済みの結果を探す。
 */
export function confirmedKey({ props, toolName, args, nowMs }: TwoStepCall): Promise<string> {
  const { idempotency_key: _ignored, ...rest } = args;
  return idempotencyKey(props.user_id, toolName, { idempotency_key: canonicalJson(rest) }, nowMs);
}

export async function findConfirmedResult<T>(call: TwoStepCall): Promise<T | null> {
  if (call.args.confirm_token === undefined) return null;
  return findStoredResult<T>(call.env.DB, await confirmedKey(call), call.props.user_id, call.nowMs);
}

export function isConfirmed(call: TwoStepCall, state: unknown): Promise<boolean> {
  return verifyConfirmToken(call.env.CONFIRM_TOKEN_SECRET, scopeOf(call, state), call.args.confirm_token ?? "", call.nowMs);
}

export function issueConfirmation(call: TwoStepCall, state: unknown) {
  return issueConfirmToken(call.env.CONFIRM_TOKEN_SECRET, scopeOf(call, state), call.nowMs);
}

function scopeOf({ props, toolName, args }: TwoStepCall, state: unknown): ConfirmScope {
  return { userId: props.user_id, toolName, args: { args: omitKeys(args), state } };
}

function omitKeys({ confirm_token: _token, idempotency_key: _key, ...rest }: TwoStepCall["args"]) {
  return rest;
}

export const CONFIRM_INSTRUCTION =
  "まだ実行していません。利用者に内容を見せて同意を得てから、同じ引数に confirm_token を付けて再度呼んでください。";
