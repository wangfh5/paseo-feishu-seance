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

const plain = (content: string) => ({ tag: "plain_text", content });
const paragraph = (content: string) => ({ tag: "div", text: plain(content) });

function button(choice: string, label: string, type: string, confirm?: string) {
  return {
    tag: "button", type, width: "fill", text: plain(label),
    behaviors: [{ type: "callback", value: { choice } }],
    ...(confirm && { confirm: { title: plain(label), text: plain(confirm) } }),
  };
}

export function toolPrompt(request: Request, allowProviderActions = false): Prompt | null {
  if (request.kind !== "tool" && request.kind !== "plan") return null;
  const isPlan = request.kind === "plan";
  const actions = request.actions ?? [];
  const elements: object[] = [paragraph(request.title || request.name)];
  if (request.description) elements.push(paragraph(request.description));
  if (isPlan) {
    const plan = request.metadata?.planText ?? request.input?.plan;
    if (!actions.length || typeof plan !== "string" || !plan.trim()) return null;
    elements.push(paragraph(plan));
  } else if (typeof request.input?.command === "string") {
    elements.push(paragraph(request.input.command));
    if (typeof request.input.cwd === "string") elements.push(paragraph(request.input.cwd));
  }
  const card = {
    schema: "2.0",
    header: { template: "orange", title: plain(isPlan ? "计划审批" : "工具审批") },
    body: { elements },
  };
  elements.push(paragraph("5 分钟内有效。操作详情不明确时，请回 Paseo 查看。"));
  let read: Prompt["read"];
  if (actions.length) {
    // Providers choose both the labels and the meaning of each ID. Never infer scope from a label.
    if (!allowProviderActions || actions.length > 12 || new Set(actions.map(a => a.id)).size !== actions.length ||
        actions.some(a => !a.id?.trim() || !a.label?.trim() || a.label.length > 100 ||
          (a.behavior !== "allow" && a.behavior !== "deny"))) return null;
    const options = new Map<string, { response: Response; receipt: string }>();
    const warning = "请核对操作范围。该选项可能影响后续请求。";
    elements.push(paragraph(warning));
    for (const [index, action] of actions.entries()) {
      const choice = "native-" + index;
      const type = action.behavior === "deny" || action.variant === "danger" ? "danger" : "default";
      elements.push(button(choice, action.label, type, warning));
      options.set(choice, {
        response: { behavior: action.behavior, selectedActionId: action.id },
        receipt: "已选择「" + action.label + "」",
      });
    }
    read = action => options.get(action.value?.choice ?? "") ?? "未知的审批操作。";
  } else {
    const canCancel = request.provider === "codex" && ["CodexBash", "CodexFileChange"].includes(request.name);
    elements.push(button("allow", "允许一次", "primary_filled"));
    elements.push({
      tag: "form", name: "denial", elements: [
        { tag: "input", name: "reason", width: "fill", max_length: 500, placeholder: plain("拒绝理由（可选）") },
        { tag: "button", name: "deny", type: "danger", width: "fill", text: plain("拒绝"), form_action_type: "submit" },
      ],
    });
    if (canCancel) elements.push(button("cancel", "拒绝并取消", "danger", "取消当前操作？"));
    read = action => {
      const choice = action.value?.choice;
      if (choice === "allow") return { response: { behavior: "allow" }, receipt: "已允许本次操作" };
      if (canCancel && choice === "cancel") {
        return { response: { behavior: "deny", interrupt: true }, receipt: "已请求取消" };
      }
      if (choice != null || (action.name && action.name !== "deny") || !action.form_value ||
          Object.keys(action.form_value).some(key => key !== "reason")) return "未知的审批操作。";
      const reason = action.form_value.reason ?? "";
      if (typeof reason !== "string" || reason.length > 500) return "请检查拒绝理由。";
      return { response: { behavior: "deny", ...(reason.trim() && { message: reason.trim() }) }, receipt: "已拒绝本次操作" };
    };
  }
  if (Buffer.byteLength(JSON.stringify(card)) > 28_000) return null;
  return { card, read };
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
    const existing = tickets.get(request.id);
    if (existing?.binding === binding && isDeepStrictEqual(existing.request, request)) return true;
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
          agent.status === "closed" || agent.providerUnavailable ||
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

  function clear(keep?: Binding | null) {
    for (const ticket of tickets.values()) {
      if (ticket.binding !== keep) finish(ticket, "通灵已变更，卡片已失效。");
    }
  }

  return { show, click, resolve, clear };
}
