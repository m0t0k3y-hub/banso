/**
 * 一覧系のページング用カーソル（docs/detailed-design.md 4.1）。
 * 中身は並び順キーの配列を JSON にして Base64URL 化したもの。AI には不透明な文字列として扱わせる。
 */
export function encodeCursor(keys: readonly (string | number)[]): string {
  const bytes = new TextEncoder().encode(JSON.stringify(keys));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** 解読できない・要素数が違うカーソルは null */
export function decodeCursor(cursor: string, length: number): (string | number)[] | null {
  try {
    const b64 = cursor.replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
    const keys: unknown = JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
    if (!Array.isArray(keys) || keys.length !== length) return null;
    if (!keys.every((k) => typeof k === "string" || typeof k === "number")) return null;
    return keys;
  } catch {
    return null;
  }
}
