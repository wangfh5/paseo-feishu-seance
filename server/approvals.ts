import { isDeepStrictEqual } from "node:util";
import type { Control } from "./control";

type Agent = ReturnType<Control["api"]["agents"]["ref"]>;
type Binding = Control["binding"];
export type Request = NonNullable<Agent["pendingPermissions"]>[number];
type Response = Parameters<Agent["respondToPermission"]>[0]["response"];
export type Action = { tag?: string; name?: string; value?: { choice?: string }; form_value?: Record<string, unknown> };
type Click = {
  context?: { open_chat_id?: string; open_message_id?: string };
  operator?: { open_id?: string };
  action?: Action;
};
export type Prompt = {
  card: object;
  read(action: Action): string | { response: Response; receipt: string };
};

export function toolPrompt(request: Request): Prompt | null {
  if (request.kind !== "tool" || request.actions?.length) return null;
  const button = (choice: string, content: string, type: string) => ({
    tag: "button", type, width: "fill", text: { tag: "plain_text", content },
    behaviors: [{ type: "callback", value: { choice } }],
  });
  return {
    card: {
      schema: "2.0",
      header: { template: "orange", title: { tag: "plain_text", content: "工具请求 · 仅本次" } },
      body: { elements: [
        { tag: "div", text: { tag: "plain_text", content: request.title || request.name } },
        { tag: "div", text: { tag: "plain_text", content: "5 分钟内有效。操作详情不明确时，请回 Paseo 查看。" } },
        button("allow", "允许一次", "primary_filled"), button("deny", "拒绝", "danger"),
      ] },
    },
    read(action) {
      const behavior = action.value?.choice;
      if (behavior !== "allow" && behavior !== "deny") return "未知的审批操作。";
      return { response: { behavior }, receipt: behavior === "allow" ? "已允许本次操作" : "已拒绝本次操作" };
    },
  };
}

type Ticket = {
  request: Request;
  binding: Binding;
  prompt: Prompt;
  chat: string;
  user: string;
  expires: number;
  message?: string;
  busy?: boolean;
  timer?: ReturnType<typeof setTimeout>;
};

export function mobileCards(io: {
  send(card: object): Promise<string | undefined>;
  update(message: string, text: string): Promise<void>;
  getBinding(): Binding | null;
  getAgent(id: string): Agent | undefined;
  checkOwner(): Promise<boolean>;
  now?: () => number;
}) {
  const now = io.now ?? Date.now;
  const tickets = new Map<string, Ticket>();
  const expired = "请求已失效，请在 Paseo 中确认。";

  function finish(ticket: Ticket, text: string) {
    if (tickets.get(ticket.request.id) !== ticket) return;
    tickets.delete(ticket.request.id);
    clearTimeout(ticket.timer);
    if (ticket.message) void io.update(ticket.message, text).catch(() => console.warn("Failed to update Feishu card"));
  }

  function resolve(id: string) {
    const ticket = tickets.get(id);
    if (ticket) finish(ticket, "请求已处理");
  }

  async function show(binding: Binding, request: Request, prompt: Prompt, chat: string, user: string) {
    if (tickets.get(request.id)?.binding === binding) return true;
    resolve(request.id);
    const ticket: Ticket = { request: structuredClone(request), binding, prompt, chat, user, expires: now() + 300_000 };
    tickets.set(request.id, ticket);
    try {
      ticket.message = await io.send(prompt.card);
    } catch {
      // Fall back to the regular desktop notification without logging request details.
    }
    if (!ticket.message || io.getBinding() !== binding || tickets.get(request.id) !== ticket) {
      finish(ticket, expired);
      return false;
    }
    ticket.timer = setTimeout(() => finish(ticket, "已过期，请回 Paseo 处理。"), 300_000);
    ticket.timer.unref?.();
    return true;
  }

  async function submit(ticket: Ticket, response: Response, receipt: string) {
    try {
      const { agentId, workspaceId } = ticket.binding;
      const handle = io.getAgent(agentId);
      if (!handle || !await io.checkOwner()) return finish(ticket, expired);
      const agent = (await handle.refresh())?.agent;
      const pending = agent?.pendingPermissions.find(item => item.id === ticket.request.id);
      if (ticket.binding !== io.getBinding() || tickets.get(ticket.request.id) !== ticket || now() >= ticket.expires ||
          agent?.id !== agentId || agent.workspaceId !== workspaceId || agent.archivedAt ||
          !isDeepStrictEqual(pending, ticket.request)) return finish(ticket, expired);
      await handle.respondToPermission({ requestId: ticket.request.id, response });
      finish(ticket, receipt);
    } catch {
      finish(ticket, "未能确认提交结果，请在 Paseo 中查看。");
    }
  }

  // Acknowledge immediately. The daemon RPC and card update may exceed Feishu's callback deadline.
  function click(event: Click) {
    const reject = (content: string) => ({ toast: { type: "error", content } });
    const id = event.context?.open_message_id;
    const ticket = id && [...tickets.values()].find(item => item.message === id);
    if (!ticket || ticket.busy || ticket.binding !== io.getBinding() || now() >= ticket.expires ||
        event.operator?.open_id !== ticket.user || event.context?.open_chat_id !== ticket.chat ||
        event.action?.tag !== "button") return reject(expired);
    const result = ticket.prompt.read(event.action);
    if (typeof result === "string") return reject(result);
    ticket.busy = true;
    void submit(ticket, result.response, result.receipt);
    return { toast: { type: "info", content: "正在提交…" } };
  }

  function clear() {
    for (const ticket of tickets.values()) finish(ticket, "通灵已变更，卡片已失效。");
  }

  return { show, click, resolve, clear };
}
