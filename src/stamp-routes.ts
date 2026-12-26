import { type Context, Hono } from "hono";
import { messagePage, stampManagePage } from "./auth/pages";
import type { ProviderProps } from "./auth/props";
import { ORIGIN } from "./auth/server";
import { findUserById, toAuthProps } from "./data/users";
import { loadProviderContext } from "./data/provider-data";
import { addShopStamp, deleteShopStamp, listShopStamps, MAX_SHOP_STAMPS, shopStampImage } from "./data/stamps";
import { isStampPng, MAX_IMAGE_BYTES } from "./lib/png";
import { verifyStampLinkToken } from "./lib/stamp-link";
import { STAMP_IMAGE_PATH } from "./stamps";

/**
 * お店のスタンプ画像の登録画面と配信（docs/detailed-design.md 14章）。
 * 画面は list_stamps が返す10分間のリンクで開く。リンクが示す事業者の権限は、毎回 D1 で確かめる。
 */
export const stampRoutes = new Hono<{ Bindings: Env }>();

type C = Context<{ Bindings: Env }, "/stamps/manage/:token">;
const LABEL_MAX = 12;
/** 画像と、フォームの区切りなどの分 */
const MAX_BODY_BYTES = MAX_IMAGE_BYTES + 16 * 1024;

stampRoutes.get(`${STAMP_IMAGE_PATH}/:id`, async (c) => {
  const image = await shopStampImage(c.env.DB, c.req.param("id"));
  if (!image) return new Response("Not Found", { status: 404, headers: { "Cache-Control": "no-store" } });
  return new Response(image, {
    headers: {
      "Content-Type": "image/png",
      // 消した画像が残り続けないよう、短めにする
      "Cache-Control": "public, max-age=3600",
      // AIアプリの中のカード（別のオリジン）から読めるようにする
      "Cross-Origin-Resource-Policy": "cross-origin",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
});

stampRoutes.get("/stamps/manage/:token", async (c) => {
  const props = await linkOwner(c);
  return props ? managePage(c, props) : linkUnavailablePage();
});

stampRoutes.post("/stamps/manage/:token", async (c) => {
  // 他のサイトから勝手に送信させない
  if (c.req.header("Origin") !== ORIGIN) return linkUnavailablePage();
  const props = await linkOwner(c);
  if (!props) return linkUnavailablePage();
  const length = Number(c.req.header("Content-Length") ?? Number.NaN);
  if (!(length <= MAX_BODY_BYTES)) return managePage(c, props, "画像が大きすぎます。別の画像でお試しください。", 413);
  const form = await c.req.formData();

  const deleteId = form.get("delete");
  if (typeof deleteId === "string") {
    const deleted = await deleteShopStamp(c.env.DB, props, deleteId, Date.now());
    logStamp("delete", deleted ? "ok" : "not_found");
    return deleted ? backToPage(c) : managePage(c, props, "そのスタンプは消せませんでした。", 404);
  }

  const label = String(form.get("label") ?? "").trim();
  // 言葉はAIアプリの文章にも入るので、改行などの制御文字を受け付けない
  if (!label || [...label].length > LABEL_MAX || /\p{C}/u.test(label)) {
    return managePage(c, props, `言葉は1〜${LABEL_MAX}文字で入れてください。`, 400);
  }
  const file = form.get("image");
  const image = file !== null && typeof file !== "string" ? await (file as File).arrayBuffer() : null;
  if (!image || !isStampPng(new Uint8Array(image))) {
    logStamp("add", "invalid_image");
    return managePage(c, props, "画像を読み取れませんでした。別の画像でお試しください。", 400);
  }
  const added = await addShopStamp(c.env.DB, props, { label, image }, Date.now());
  logStamp("add", added ? "ok" : "limit_exceeded");
  return added ? backToPage(c) : managePage(c, props, `登録できるのは${MAX_SHOP_STAMPS}件までです。使わないものを消してください。`, 409);
});

stampRoutes.onError((error) => {
  console.error(JSON.stringify({ event: "stamp", step: "flow", status: "exception", error_type: error.name }));
  return messagePage("エラーが発生しました", "時間をおいて、もう一度お試しください。", { status: 500 });
});

/** リンクの事業者。期限切れ・無効化された事業者・停止中の店なら null */
async function linkOwner(c: C): Promise<ProviderProps | null> {
  const userId = await verifyStampLinkToken(c.env.CONFIRM_TOKEN_SECRET, c.req.param("token"), Date.now());
  const user = userId ? await findUserById(c.env.DB, userId) : null;
  if (!user || user.role !== "provider") return null;
  const props = toAuthProps(user) as ProviderProps;
  return (await loadProviderContext(c.env.DB, props)) ? props : null;
}

async function managePage(c: C, props: ProviderProps, error?: string, status = 200): Promise<Response> {
  const stamps = (await listShopStamps(c.env.DB, props.workspace_id)).map((s) => ({
    ...s,
    imagePath: `${STAMP_IMAGE_PATH}/${s.id}`,
    canDelete: props.provider_role === "owner" || s.created_by === props.user_id,
  }));
  return stampManagePage({ stamps, limit: MAX_SHOP_STAMPS, labelMax: LABEL_MAX, error, status });
}

/** 再読み込みで二重に送られないよう、画面を開き直させる */
function backToPage(c: C): Response {
  return new Response(null, { status: 303, headers: { Location: `/stamps/manage/${c.req.param("token")}`, "Cache-Control": "no-store" } });
}

function linkUnavailablePage(): Response {
  return messagePage("このリンクは使えません", "リンクの期限は10分です。AIアプリで「スタンプを登録したい」と伝えて、新しいリンクを開いてください。", {
    status: 410,
  });
}

/** 記録するのは操作と結果の種別だけ（docs/basic-design.md 6.7） */
function logStamp(step: "add" | "delete", status: string): void {
  console.log(JSON.stringify({ event: "stamp", step, status }));
}
