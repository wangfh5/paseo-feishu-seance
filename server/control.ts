import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { SeanceBinding } from "../shared/seance";

export type Control = {
  api: PluginHandlerContext["paseo"];
  binding: SeanceBinding;
  current: () => boolean;
  sentAt: number;
};
export type Incoming = {
  chat_id?: string;
  chat_type?: string;
  content?: string;
  create_time?: string;
  message_id?: string;
  message_type?: string;
};

// A retry from an earlier connection or binding must not control a newer turn.
export function controlGate(started = Date.now()) {
  let busy = false;
  return async (
    message: Incoming,
    target: string,
    api: Control["api"] | null,
    binding: SeanceBinding | null,
    current: () => boolean,
    run: (context: Control) => Promise<string>,
  ): Promise<string> => {
    if (message.chat_type !== "p2p" || message.chat_id !== target) return "请在配置的机器人私聊中操作。";
    if (!api) return "插件还没连上 Paseo，请先在桌面端打开 Paseo。";
    if (!binding || !current()) return "通灵已变更，请用 /status 确认后重试。";
    const sentAt = Number(message.create_time);
    const now = Date.now();
    if (!Number.isSafeInteger(sentAt) || sentAt < Math.max(started, Date.parse(binding.boundAt), now - 120_000)
        || sentAt > now + 30_000) return "命令已过期，请重新发送。";
    if (busy) return "上一条命令处理中，请稍后重试。";
    busy = true;
    try {
      return await run({ api, binding, current, sentAt });
    } catch {
      return "操作失败，请在 Paseo 中检查会话状态。";
    } finally {
      busy = false;
    }
  };
}
