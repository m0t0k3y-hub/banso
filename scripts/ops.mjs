// 運営者CLIの入口。操作の中身は src/ops/commands.ts（Worker と同じコードを使う）。
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { getPlatformProxy, unstable_readConfig } from "wrangler";

const CONFIG = fileURLToPath(new URL("../wrangler.jsonc", import.meta.url));

// Worker 用の TypeScript を Node で直接読む。拡張子なしの import を補い、cloudflare:workers は必要な分だけ代わりを渡す。
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "cloudflare:workers") {
      const source = "export const env = globalThis.__opsEnv; export class WorkerEntrypoint {}";
      return { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true };
    }
    if (specifier.startsWith(".") && context.parentURL?.startsWith("file:")) {
      const url = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(url)) return next(url.href, context);
    }
    return next(specifier, context);
  },
});

// 認可ライブラリは Worker の互換フラグを見る。CLI は CIMD の取得をしないので、無関係な警告を出させない。
globalThis.Cloudflare ??= { compatibilityFlags: { global_fetch_strictly_public: true } };

/** --remote のときは、本番の D1 / KV につなぐ一時的な設定を作る（.dev.vars は読まれない） */
async function connect(remote) {
  if (!remote) {
    const persist = process.env.BANSO_OPS_PERSIST ? { path: process.env.BANSO_OPS_PERSIST } : true;
    return getPlatformProxy({ configPath: CONFIG, persist, remoteBindings: false });
  }
  const config = unstable_readConfig({ config: CONFIG });
  const bindings = [...config.d1_databases.map((d) => d.database_id), ...config.kv_namespaces.map((k) => k.id)];
  if (bindings.some((id) => !id || /^[0-]+$/.test(id))) {
    throw new Error("wrangler.jsonc の D1 / KV の ID が仮の値です。本番の ID に置き換えてください。");
  }
  const dir = await mkdtemp(join(tmpdir(), "banso-ops-"));
  try {
    const configPath = join(dir, "wrangler.json");
    await writeFile(
      configPath,
      JSON.stringify({
        name: config.name,
        account_id: config.account_id,
        compatibility_date: config.compatibility_date,
        vars: config.vars,
        d1_databases: config.d1_databases.map(({ binding, database_name, database_id }) => ({ binding, database_name, database_id, remote: true })),
        kv_namespaces: config.kv_namespaces.map(({ binding, id }) => ({ binding, id, remote: true })),
      }),
    );
    return await getPlatformProxy({ configPath, persist: false, envFiles: [] });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function parseArgv(argv) {
  const positionals = [];
  const options = {};
  const flags = { remote: false, yes: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      positionals.push(arg);
      continue;
    }
    const [key, ...inline] = arg.slice(2).split("=");
    if (Object.hasOwn(flags, key) && inline.length === 0) {
      flags[key] = true;
      continue;
    }
    const value = inline.length ? inline.join("=") : argv[++i];
    // 値の書き忘れで、次の項目名を値として登録しない
    if (value === undefined || (!inline.length && value.startsWith("--"))) throw new Error(`--${key} の値がありません。`);
    options[key] = value;
  }
  if (positionals.length > 2) throw new Error(`余分な引数です: ${positionals.slice(2).join(" ")}`);
  return { name: positionals[0], target: positionals[1], options, flags };
}

async function confirm() {
  if (!process.stdin.isTTY) throw new Error("確認の質問ができません。内容を確かめたうえで --yes を付けてください。");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await rl.question("実行しますか？ [y/N] ")).trim());
  } finally {
    rl.close();
  }
}

async function main() {
  const { name, target, options, flags } = parseArgv(process.argv.slice(2));
  if (flags.help || !name) {
    globalThis.__opsEnv = { PUBLIC_ORIGIN: "http://localhost" };
    console.log((await import("../src/ops/commands.ts")).usage());
    return;
  }
  const proxy = await connect(flags.remote);
  try {
    globalThis.__opsEnv = proxy.env;
    const { prepareCommand } = await import("../src/ops/commands.ts");
    console.log(flags.remote ? "対象: 本番" : "対象: ローカル");
    const prepared = await prepareCommand(
      { env: proxy.env, readFile: (path) => readFile(path, "utf8"), nowMs: Date.now() },
      name,
      target,
      options,
    );
    if ("output" in prepared) {
      console.log(prepared.output);
      return;
    }
    console.log(prepared.preview);
    if (!flags.yes && !(await confirm())) {
      console.log("中止しました。");
      return;
    }
    console.log(await prepared.execute());
  } finally {
    await proxy.dispose();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
