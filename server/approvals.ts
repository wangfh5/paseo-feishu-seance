import { randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Control } from "./control";

type Agent = ReturnType<Control["api"]["agents"]["ref"]>;
type Request = NonNullable<Agent["pendingPermissions"]>[number];
type Ticket = { binding: Control["binding"]; request: Request; expires: number };

export function mobileApprovals(enabled = false, now = Date.now) {
  const tickets = new Map<string, Ticket>();
  const desktop = "请在 Paseo 中处理此请求。";
  const invalid = "编号无效、已处理或已过期，请在 Paseo 中确认。";

  function resolve(requestId: string) {
    for (const [code, ticket] of tickets) {
      if (ticket.request.id === requestId || ticket.expires <= now()) tickets.delete(code);
    }
  }

  function notice(binding: Control["binding"] | null, request: Request): string {
    const title = `⚠️ 有待批准：${request.title ?? request.name}`;
    // Custom actions can include session-wide grants. Leave those choices to Paseo.
    resolve(request.id);
    if (enabled !== true || !binding || request.kind !== "tool" || request.actions?.length) {
      return `${title}，${desktop}`;
    }
    const code = randomBytes(6).toString("hex");
    tickets.set(code, { binding, request: structuredClone(request), expires: now() + 300_000 });
    return [title, "请先核对操作，详情不清楚时请回到 Paseo。编号 5 分钟内有效。",
      `仅允许本次：\`/approve ${code}\``, `拒绝本次：\`/deny ${code}\``].join("\n");
  }

  async function reply(ctx: Control, code: string, behavior: "allow" | "deny"): Promise<string> {
    if (enabled !== true) return desktop;
    const ticket = tickets.get(code);
    if (!ticket || ticket.expires <= now() || ticket.binding !== ctx.binding) return invalid;
    const { agentId, workspaceId } = ctx.binding;
    const handle = ctx.api.agents.ref(agentId);
    const agent = (await handle.refresh())?.agent;
    const pending = agent?.pendingPermissions.find(item => item.id === ticket.request.id);
    if (!ctx.current() || agent?.id !== agentId || agent.workspaceId !== workspaceId || agent.archivedAt ||
        !isDeepStrictEqual(pending, ticket.request) || ticket.expires <= now() || !tickets.delete(code)) {
      return invalid;
    }
    // Consume before awaiting the RPC. Never send session-wide policy updates.
    await handle.respondToPermission({ requestId: ticket.request.id, response: { behavior } });
    return behavior === "allow" ? "已允许本次操作。" : "已拒绝本次操作。";
  }

  return { notice, reply, resolve };
}
