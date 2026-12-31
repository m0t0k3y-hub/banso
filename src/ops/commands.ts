import { z } from "zod";
import { revokeUserGrants } from "../auth/revoke";
import { DELETION_GRACE_MS, deletionScheduledMs } from "../data/deactivate-client";
import { createInviteStatement } from "../data/invites";
import { createWorkspaceStatement, newWorkspaceSchema, workspaceFields } from "../data/workspaces";
import { msToIso } from "../lib/time";
import type { DomainType } from "../skills";
import { buildDemoRows, countDemoClients, deleteDemoStatement, insertDemoStatements, MAX_DEMO_CLIENTS } from "./demo-data";

/**
 * 運営者CLIの操作（docs/detailed-design.md 9章）。Node での起動・対話は scripts/ops.mjs が受け持つ。
 * 変更する操作は、まず内容の確認文（preview）を返し、運営者が同意してから execute を呼ぶ。
 */
export class OpsError extends Error {}

export interface OpsContext {
  env: Pick<Env, "DB" | "OAUTH_KV" | "PUBLIC_ORIGIN">;
  readFile: (path: string) => Promise<string>;
  nowMs: number;
}

export type Prepared = { output: string } | { preview: string; execute: () => Promise<string> };

interface Command {
  summary: string;
  /** 位置引数（1つまで） */
  target?: string;
  options: Record<string, string>;
  prepare: (ctx: OpsContext, target: string, options: Record<string, string>) => Promise<Prepared>;
}

const PLACEHOLDER_HOST = "banso.example.com";
const displayName = z.string().trim().min(1).max(50);

export const commands: Record<string, Command> = {
  "workspace:create": {
    summary: "ワークスペースを作り、オーナーの招待リンクを発行する",
    options: {
      name: "店の名前（必須）",
      domain: "業種: fitness / english / beauty_esthetic（必須）",
      "line-url": "公式LINEのURL（必須）",
      owner: "オーナーの表示名（必須）",
      phone: "電話番号",
      hours: "受付時間",
      timezone: "タイムゾーン（既定 Asia/Tokyo）",
    },
    async prepare({ env, nowMs }, _target, o) {
      const ws = parse(newWorkspaceSchema, {
        name: o.name,
        domain_type: o.domain,
        line_url: o["line-url"],
        phone: o.phone,
        reception_hours: o.hours,
        timezone: o.timezone,
      });
      const owner = parse(z.object({ owner: displayName }), { owner: o.owner }).owner;
      const origin = inviteOrigin(env);
      return {
        preview: lines("次のワークスペースを作り、オーナーの招待を発行します。", {
          店名: ws.name,
          業種: ws.domain_type,
          公式LINE: ws.line_url,
          電話: ws.phone ?? "（なし）",
          受付時間: ws.reception_hours ?? "（なし）",
          タイムゾーン: ws.timezone,
          オーナー: owner,
        }),
        async execute() {
          const workspace = createWorkspaceStatement(env.DB, ws, nowMs);
          const invite = await ownerInvite(env.DB, workspace.id, owner, nowMs);
          await env.DB.batch([workspace.statement, invite.statement]);
          return `ワークスペースID: ${workspace.id}\n${inviteText(origin, invite)}`;
        },
      };
    },
  },

  "workspace:list": {
    summary: "ワークスペースの一覧",
    options: {},
    async prepare({ env }) {
      const { results } = await env.DB.prepare(
        `SELECT w.id, w.name, w.domain_type, w.status,
                (SELECT COUNT(*) FROM users u WHERE u.workspace_id = w.id AND u.role = 'client' AND u.status = 'active') AS clients
           FROM workspaces w ORDER BY w.id`,
      ).all<{ id: string; name: string; domain_type: string; status: string; clients: number }>();
      if (results.length === 0) return { output: "ワークスペースはありません。" };
      return { output: results.map((w) => `${w.id}  ${w.status}  ${w.domain_type}  ${w.name}  顧客${w.clients}人`).join("\n") };
    },
  },

  "workspace:show": {
    summary: "設定、事業者、復旧できる退会者を表示する（顧客の記録は表示しない）",
    target: "workspace-id",
    options: {},
    async prepare({ env, nowMs }, id) {
      const ws = await findWorkspace(env.DB, id);
      const providers = await env.DB.prepare(
        `SELECT u.id, u.display_name, u.provider_role, u.status, u.email IS NOT NULL AS has_email,
                (SELECT COUNT(*) FROM client_profiles p JOIN users c ON c.id = p.client_id
                  WHERE p.assigned_provider_id = u.id AND c.status = 'active') AS clients
           FROM users u WHERE u.workspace_id = ? AND u.role = 'provider' ORDER BY u.id`,
      )
        .bind(id)
        .all<{ id: string; display_name: string; provider_role: string; status: string; has_email: number; clients: number }>();
      const left = await env.DB.prepare(
        `SELECT id, display_name, deactivated_at FROM users
          WHERE workspace_id = ? AND role = 'client' AND status = 'deactivated' AND deactivated_at > ? ORDER BY deactivated_at`,
      )
        .bind(id, msToIso(nowMs - DELETION_GRACE_MS))
        .all<{ id: string; display_name: string; deactivated_at: string }>();
      return {
        output: [
          lines(`${ws.name}（${ws.status}）`, {
            業種: ws.domain_type,
            公式LINE: ws.line_url,
            電話: ws.phone ?? "（なし）",
            受付時間: ws.reception_hours ?? "（なし）",
            タイムゾーン: ws.timezone,
            未記録の通知: `${ws.inactivity_alert_days}日`,
            追記欄: ws.skill_addendum ?? "（なし）",
          }),
          "事業者:",
          ...providers.results.map((p) => `  ${p.id}  ${p.provider_role}  ${p.status}  ${p.display_name}  担当${p.clients}人  通知メール${p.has_email ? "あり" : "なし"}`),
          "復旧できる退会者:",
          ...left.results.map(
            (c) => `  ${c.id}  ${c.display_name}  削除予定 ${msToIso(deletionScheduledMs(Date.parse(c.deactivated_at)))}`,
          ),
        ].join("\n"),
      };
    },
  },

  "workspace:update": {
    summary: "店の設定を変える（指定した項目だけ。空文字で未設定に戻す）",
    target: "workspace-id",
    options: {
      name: "店の名前",
      "line-url": "公式LINEのURL",
      phone: "電話番号",
      hours: "受付時間",
      timezone: "タイムゾーン",
      "alert-days": "未記録を知らせる日数（1〜90）",
      "addendum-file": "追記欄（skill_addendum）の本文ファイル（2,000字まで）",
    },
    async prepare({ env, readFile, nowMs }, id, o) {
      const before = await findWorkspace(env.DB, id);
      const changes = parse(z.object(workspaceFields).partial(), {
        name: o.name,
        line_url: o["line-url"],
        phone: o.phone,
        reception_hours: o.hours,
        timezone: o.timezone,
        inactivity_alert_days: o["alert-days"],
        skill_addendum: o["addendum-file"] === undefined ? undefined : await readFile(o["addendum-file"]),
      });
      const entries = Object.entries(changes).filter(([, v]) => v !== undefined) as [keyof typeof workspaceFields, string | number | null][];
      if (entries.length === 0) throw new OpsError("変える項目を指定してください。");
      const diff = entries.map(([k, v]) => `  ${k}: ${before[k] ?? "（なし）"} → ${v ?? "（なし）"}`);
      if (changes.skill_addendum) diff.push("追記欄が安全ルール（受診の優先など）と矛盾していないか、本文を確認してください。");
      return {
        preview: [`${before.name} の設定を変えます。`, ...diff].join("\n"),
        async execute() {
          // 列名は workspaceFields のキーだけなので、利用者の入力は SQL に入らない
          await env.DB.prepare(
            `UPDATE workspaces SET ${entries.map(([k]) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`,
          )
            .bind(...entries.map(([, v]) => v), msToIso(nowMs), id)
            .run();
          return "変更しました。";
        },
      };
    },
  },

  "workspace:suspend": statusCommand("suspended"),
  "workspace:resume": statusCommand("active"),

  "owner:invite": {
    summary: "オーナーの招待リンクを発行し直す（紛失・期限切れのとき）",
    target: "workspace-id",
    options: { owner: "オーナーの表示名（必須）" },
    async prepare({ env, nowMs }, id, o) {
      const ws = await findWorkspace(env.DB, id);
      if (ws.status !== "active") throw new OpsError("停止中のワークスペースの招待は使えません。先に workspace:resume してください。");
      const owner = parse(z.object({ owner: displayName }), { owner: o.owner }).owner;
      const origin = inviteOrigin(env);
      return {
        preview: `${ws.name} のオーナーとして ${owner} さんの招待を発行します。店の全顧客の記録を見られる権限です。`,
        async execute() {
          const invite = await ownerInvite(env.DB, id, owner, nowMs);
          await invite.statement.run();
          return inviteText(origin, invite);
        },
      };
    },
  },

  "staff:deactivate": {
    summary: "スタッフ事業者を無効にする（担当顧客が残っていれば拒否）",
    target: "user-id",
    options: { reason: "理由" },
    async prepare({ env, nowMs }, id, o) {
      const user = await findUser(env.DB, id);
      if (user.role !== "provider") throw new OpsError("事業者ではありません。");
      if (user.provider_role === "owner") throw new OpsError("オーナーは無効にできません。");
      return {
        preview: `${user.workspace_name} のスタッフ ${user.display_name} さんを無効にし、接続をすべて切ります。`,
        async execute() {
          const now = msToIso(nowMs);
          // 確認のあとで担当が増えた場合に備え、条件は更新と同じ文で確かめる
          const { meta } = await env.DB.prepare(
            `UPDATE users SET status = 'deactivated', deactivated_at = ?, deactivated_by = NULL, deactivation_reason = ?, email = NULL, updated_at = ?
              WHERE id = ? AND role = 'provider' AND provider_role = 'staff' AND status = 'active'
                AND NOT EXISTS (SELECT 1 FROM client_profiles p JOIN users c ON c.id = p.client_id
                                 WHERE p.assigned_provider_id = users.id AND c.status = 'active')`,
          )
            .bind(now, o.reason || null, now, id)
            .run();
          if (meta.changes === 0 && (await findUser(env.DB, id)).status === "active") {
            throw new OpsError("担当顧客が残っています。先にオーナーが担当を付け替えてください。");
          }
          // すでに無効でも失効はやり直す（前回ここで失敗した場合のため）
          await revokeUserGrants(env as Env, id);
          return "無効にしました。";
        },
      };
    },
  },

  "client:restore": {
    summary: "退会・契約終了から30日以内の顧客を元に戻す",
    target: "user-id",
    options: { "assign-to": "新しい担当事業者のID（元の担当が無効なときは必須）" },
    async prepare({ env, nowMs }, id, o) {
      const user = await findUser(env.DB, id);
      const deadline = msToIso(nowMs - DELETION_GRACE_MS);
      if (user.role !== "client" || user.status !== "deactivated") throw new OpsError("退会した顧客ではありません。");
      if (!user.deactivated_at || user.deactivated_at <= deadline) throw new OpsError("30日を過ぎたため、元に戻せません。");
      const providerId = o["assign-to"] ?? user.assigned_provider_id;
      const provider = providerId
        ? await env.DB.prepare(
            "SELECT id, display_name FROM users WHERE id = ? AND workspace_id = ? AND role = 'provider' AND status = 'active'",
          )
            .bind(providerId, user.workspace_id)
            .first<{ id: string; display_name: string }>()
        : null;
      if (!provider) throw new OpsError("担当事業者が無効か、見つかりません。--assign-to で同じ店の有効な事業者を指定してください。");
      return {
        preview: `${user.workspace_name} の顧客 ${user.display_name} さんを元に戻します（担当: ${provider.display_name}）。本人の依頼であることを確認してください。`,
        async execute() {
          const now = msToIso(nowMs);
          const restorable = "SELECT 1 FROM users c WHERE c.id = ? AND c.status = 'deactivated' AND c.deactivated_at > ?";
          const [, restored] = await env.DB.batch([
            env.DB.prepare(
              `UPDATE client_profiles SET assigned_provider_id = ?, updated_at = ? WHERE client_id = ? AND EXISTS (${restorable})`,
            ).bind(provider.id, now, id, id, deadline),
            env.DB.prepare(
              `UPDATE users SET status = 'active', deactivated_at = NULL, deactivated_by = NULL, deactivation_reason = NULL, updated_at = ?
                WHERE id = ? AND role = 'client' AND status = 'deactivated' AND deactivated_at > ?`,
            ).bind(now, id, deadline),
          ]);
          if (restored!.meta.changes === 0) throw new OpsError("元に戻せませんでした。状態を確かめてください。");
          return "元に戻しました。顧客は、AIアプリからもう一度接続（ログイン）する必要があります。";
        },
      };
    },
  },

  "demo:seed": {
    summary: "試用のためのダミー顧客を、30日分の架空の記録つきで登録する",
    target: "workspace-id",
    options: { count: `人数（1〜${MAX_DEMO_CLIENTS}、既定30）` },
    async prepare({ env, nowMs }, id, o) {
      const ws = await findWorkspace(env.DB, id);
      const { count } = parse(z.object({ count: z.coerce.number().int().min(1).max(MAX_DEMO_CLIENTS).default(30) }), { count: o.count });
      const existing = await countDemoClients(env.DB, id);
      if (existing > 0) throw new OpsError(`ダミー顧客がすでに${existing}人います。作り直すときは、先に demo:clear で消してください。`);
      const { results: providers } = await env.DB.prepare(
        "SELECT id, display_name FROM users WHERE workspace_id = ? AND role = 'provider' AND status = 'active' ORDER BY id",
      )
        .bind(id)
        .all<{ id: string; display_name: string }>();
      if (providers.length === 0) throw new OpsError("担当にできる事業者がいません。先にオーナーの招待を受諾してください。");
      const real = await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE workspace_id = ? AND role = 'client' AND status = 'active'")
        .bind(id)
        .first<{ n: number }>();
      const rows = buildDemoRows({
        workspaceId: id,
        domainType: ws.domain_type as DomainType,
        timezone: ws.timezone,
        inactivityAlertDays: Number(ws.inactivity_alert_days),
        providerIds: providers.map((p) => p.id),
        count,
        nowMs,
      });
      return {
        preview: lines(`${ws.name} にダミー顧客を登録します。いまいる顧客と同じ一覧に並びます。`, {
          公開URLの設定: env.PUBLIC_ORIGIN,
          業種: ws.domain_type,
          いまの顧客: `${real!.n}人（変更しません）`,
          ダミー顧客: `${count}人`,
          記録: `${rows.daily_logs.length}件`,
          長期の計画: `${rows.plans.length}人分`,
          担当: providers.map((p) => p.display_name).join("、"),
        }),
        async execute() {
          await env.DB.batch(insertDemoStatements(env.DB, rows));
          return `ダミー顧客を${count}人登録しました。消すときは demo:clear を使ってください。`;
        },
      };
    },
  },

  "demo:clear": {
    summary: "demo:seed で登録したダミー顧客を、記録ごとすべて消す（元に戻せない）",
    target: "workspace-id",
    options: {},
    async prepare({ env }, id) {
      const ws = await findWorkspace(env.DB, id);
      const count = await countDemoClients(env.DB, id);
      if (count === 0) return { output: "ダミー顧客はいません。" };
      return {
        preview: `${ws.name} のダミー顧客${count}人と、その記録・目標・計画・伝言をすべて消します。ほかの顧客は消しません。`,
        async execute() {
          await deleteDemoStatement(env.DB, id).run();
          return `ダミー顧客を${count}人消しました。`;
        },
      };
    },
  },
};

function statusCommand(status: "active" | "suspended"): Command {
  const suspend = status === "suspended";
  return {
    summary: suspend ? "ワークスペースを停止する" : "停止を解除する",
    target: "workspace-id",
    options: {},
    async prepare({ env, nowMs }, id) {
      const ws = await findWorkspace(env.DB, id);
      if (ws.status === status) return { output: `すでに ${status} です。` };
      return {
        preview: suspend
          ? `${ws.name} を停止します。顧客は記録の閲覧と退会だけができ、招待は使えなくなります。`
          : `${ws.name} の停止を解除します。`,
        async execute() {
          await env.DB.prepare("UPDATE workspaces SET status = ?, updated_at = ? WHERE id = ?")
            .bind(status, msToIso(nowMs), id)
            .run();
          return suspend ? "停止しました。" : "停止を解除しました。";
        },
      };
    },
  };
}

/** 引数を解釈し、実行の準備をする。書き込みは返り値の execute を呼ぶまで行わない。 */
export async function prepareCommand(ctx: OpsContext, name: string, target: string | undefined, options: Record<string, string>) {
  const command = Object.hasOwn(commands, name) ? commands[name]! : undefined;
  if (!command) throw new OpsError(`不明な操作です: ${name}\n\n${usage()}`);
  for (const key of Object.keys(options)) {
    if (!Object.hasOwn(command.options, key)) throw new OpsError(`${name} に --${key} はありません。`);
  }
  if (command.target && !target) throw new OpsError(`${command.target} を指定してください。`);
  if (!command.target && target) throw new OpsError(`余分な引数です: ${target}`);
  return command.prepare(ctx, target ?? "", options);
}

export function usage(): string {
  const body = Object.entries(commands).map(([name, c]) =>
    [
      `  ${name}${c.target ? ` <${c.target}>` : ""}  ${c.summary}`,
      ...Object.entries(c.options).map(([key, text]) => `      --${key}  ${text}`),
    ].join("\n"),
  );
  return [
    "使い方: pnpm ops <操作> [対象のID] [--項目 値] [--remote] [--yes]",
    "  --remote  本番の D1 / KV に対して行う（付けなければローカル）",
    "  --yes     確認の質問を省く",
    "",
    ...body,
  ].join("\n");
}

function parse<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new OpsError(
    ["引数が正しくありません。", ...result.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`)].join("\n"),
  );
}

function ownerInvite(db: D1Database, workspaceId: string, owner: string, nowMs: number) {
  return createInviteStatement(
    db,
    { workspaceId, providerRole: "owner", displayName: owner, assignedProviderId: null, createdBy: null },
    nowMs,
  );
}

function inviteOrigin(env: OpsContext["env"]): string {
  const url = new URL(env.PUBLIC_ORIGIN);
  if (url.hostname === PLACEHOLDER_HOST) {
    throw new OpsError("PUBLIC_ORIGIN が仮の値です。ローカルなら .dev.vars、本番なら wrangler.jsonc に公開URLを設定してください。");
  }
  return url.origin;
}

const inviteText = (origin: string, invite: { token: string; expiresAt: string }) =>
  `招待リンク（再表示できません。本人にだけ渡してください）:\n${origin}/invite/${invite.token}\n期限: ${invite.expiresAt}`;

function lines(title: string, items: Record<string, string>): string {
  return [title, ...Object.entries(items).map(([k, v]) => `  ${k}: ${v}`)].join("\n");
}

type WorkspaceRow = Record<keyof typeof workspaceFields, string | number | null> & { status: string; domain_type: string };

async function findWorkspace(db: D1Database, id: string) {
  const row = await db
    .prepare(
      `SELECT name, domain_type, status, line_url, phone, reception_hours, timezone, inactivity_alert_days, skill_addendum
         FROM workspaces WHERE id = ?`,
    )
    .bind(id)
    .first<WorkspaceRow & { name: string; line_url: string; timezone: string; phone: string | null; reception_hours: string | null; skill_addendum: string | null }>();
  if (!row) throw new OpsError("ワークスペースが見つかりません。");
  return row;
}

async function findUser(db: D1Database, id: string) {
  const row = await db
    .prepare(
      `SELECT u.role, u.provider_role, u.status, u.display_name, u.deactivated_at, u.workspace_id, w.name AS workspace_name,
              p.assigned_provider_id
         FROM users u JOIN workspaces w ON w.id = u.workspace_id LEFT JOIN client_profiles p ON p.client_id = u.id
        WHERE u.id = ?`,
    )
    .bind(id)
    .first<{
      role: string;
      provider_role: string | null;
      status: string;
      display_name: string;
      deactivated_at: string | null;
      workspace_id: string;
      workspace_name: string;
      assigned_provider_id: string | null;
    }>();
  if (!row) throw new OpsError("利用者が見つかりません。");
  return row;
}
