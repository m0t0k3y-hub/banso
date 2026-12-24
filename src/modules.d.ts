// wrangler.jsonc の rules（Text）で Markdown を文字列として import する
declare module "*.md" {
  const content: string;
  export default content;
}

declare module "*.html" {
  const content: string;
  export default content;
}
