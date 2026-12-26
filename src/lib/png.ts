/**
 * スタンプ画像の検査（docs/detailed-design.md 14章）。登録画面が縮小して PNG に変換したものだけを受け取る。
 * 写真の撮影場所などの付帯情報を配信しないよう、描画に要るチャンク以外を含むものは断る。
 */
export const MAX_IMAGE_BYTES = 512 * 1024;
export const MAX_IMAGE_SIDE = 320;

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** ブラウザの canvas が書き出しうる、描画と色のためのチャンク */
const ALLOWED = new Set(["IHDR", "PLTE", "tRNS", "IDAT", "IEND", "sRGB", "gAMA", "cHRM", "iCCP", "sBIT", "pHYs", "cICP"]);

export function isStampPng(bytes: Uint8Array): boolean {
  if (bytes.length > MAX_IMAGE_BYTES || SIGNATURE.some((b, i) => bytes[i] !== b)) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = SIGNATURE.length;
  let first = true;
  let hasData = false;
  // チャンク = 長さ(4) + 種類(4) + 中身 + CRC(4)
  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    const end = offset + 12 + length;
    if (!ALLOWED.has(type) || end > bytes.length || first !== (type === "IHDR")) return false;
    if (type === "IHDR") {
      if (length !== 13) return false;
      const [width, height] = [view.getUint32(offset + 8), view.getUint32(offset + 12)];
      if (width < 1 || height < 1 || width > MAX_IMAGE_SIDE || height > MAX_IMAGE_SIDE) return false;
    }
    if (type === "IDAT") hasData = true;
    if (type === "IEND") return hasData && end === bytes.length;
    first = false;
    offset = end;
  }
  return false;
}
