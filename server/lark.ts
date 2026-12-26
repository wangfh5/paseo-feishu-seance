import type * as Lark from "@larksuiteoapi/node-sdk";
import type { Config } from "./config";

let sdk: typeof Lark | null = null;

// Paseo 把 lark SDK 一起打进服务端 bundle，并在没有 __dirname 的作用域里求值；
// SDK 加载时会用 __dirname 找自己的 package.json 拼 User-Agent（找不到记为 unknown）。
// 所以先放一个占位值，再惰性 require（esbuild 会把这个 require 一起打包）。
export function lark(): typeof Lark {
  if (!sdk) {
    (globalThis as { __dirname?: string }).__dirname ??= "/";
    sdk = require("@larksuiteoapi/node-sdk") as typeof Lark;
  }
  return sdk;
}

const nothing = () => {};
// SDK 自带的 logger 会把失败的请求整个打出来，里面有 App Secret，所以每个 SDK 对象都用这个。
export const silent = { error: nothing, warn: nothing, info: nothing, debug: nothing, trace: nothing };

export const clientOptions = ({ appId, appSecret, brand }: Config) => ({
  appId,
  appSecret,
  domain: brand === "lark" ? lark().Domain.Lark : lark().Domain.Feishu,
  logger: silent,
});

/** 一行说明 SDK 调用为什么失败。别把 error 对象本身写进日志：失败的请求里带着 App Secret。 */
export function plainError(error: unknown): string {
  const e = error as { message?: string; description?: string; response?: { data?: { code?: number; msg?: string } } } | null;
  const data = e?.response?.data;
  return data?.msg ? `${data.msg} (${data.code})` : e?.description || e?.message || "未知错误";
}

/** 卡片里只要有一张没上传到飞书的图片，整张卡片都会被拒收：网络图片改成链接，本机图片写成 [图片]，代码里的不动。 */
export const withoutImages = (text: string) =>
  text.replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`|!\[([^\]]*)\]\(([^)]*)\)/g, (match, alt?: string, url?: string) =>
    url === undefined ? match : /^https?:/.test(url) ? `[${alt || "图片"}](${url})` : "[图片]");

export const markdownCard = (text: string) => JSON.stringify({
  schema: "2.0",
  config: { wide_screen_mode: true },
  body: { elements: [{ tag: "markdown", content: withoutImages(text) }] },
});
