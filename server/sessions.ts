import type { Control } from "./control";

type Agent = Awaited<ReturnType<Control["api"]["agents"]["list"]>>["entries"][number]["agent"];

const PARENT_LABEL = "paseo.parent-agent-id";

async function workspaceAgents({ api, binding }: Control) {
  const agents: Agent[] = [];
  let cursor: string | undefined;
  do {
    const result = await api.agents.list({ scope: "active", page: { limit: 100, cursor } });
    for (const { agent } of result.entries) {
      // "closed" only means the idle runtime was unloaded; the next message starts it again.
      if (agent.workspaceId === binding.workspaceId && !agent.archivedAt && !agent.providerUnavailable) agents.push(agent);
    }
    cursor = result.pageInfo.nextCursor ?? undefined;
  } while (cursor);
  const lastUsed = (agent: Agent) => Date.parse(agent.lastUserMessageAt ?? agent.createdAt);
  return agents.sort((a, b) => lastUsed(b) - lastUsed(a));
}

export async function listSessions(ctx: Control, argument: string): Promise<string> {
  const all = argument.toLowerCase() === "all";
  if (argument && !all) return "用法：/sessions 或 /sessions all（包括子 agent）";
  const agents = await workspaceAgents(ctx);
  if (!ctx.current()) return "通灵已变更，请重新查看会话。";
  const isCurrent = (id: string) => id === ctx.binding.agentId;
  const visible = agents.filter((agent) => all || !agent.labels[PARENT_LABEL] || isCurrent(agent.id));
  const lines = visible.slice(0, 30).map(({ id, title, status, labels }) => {
    let length = 4;
    while (length < id.length && agents.some((other) => other.id !== id && other.id.startsWith(id.slice(0, length)))) length++;
    const notes = [isCurrent(id) && "当前", status === "running" && "运行中", labels[PARENT_LABEL] && "子 agent"].filter(Boolean);
    const label = (title || "未命名").replace(/[\r\n<>]/g, " ").slice(0, 60);
    return `\`${id.slice(0, length)}\` ${label}${notes.length ? `（${notes.join("，")}）` : ""}`;
  });
  if (visible.length > lines.length) lines.push(`仅显示最近用过的 ${lines.length} 个，共 ${visible.length} 个。`);
  const hidden = agents.length - visible.length;
  if (hidden) lines.push(`另有 ${hidden} 个子 agent，发 /sessions all 查看。`);
  return ["**当前工作区的会话** · 发「/switch 会话ID」切换", ...lines].join("\n");
}

export async function switchSession(
  ctx: Control,
  selector: string,
  switchTo: (ctx: Control, id: string) => Promise<boolean>,
): Promise<string> {
  if (!selector) return listSessions(ctx, "");
  const agents = await workspaceAgents(ctx);
  if (!ctx.current()) return "通灵已变更，请重新查看会话。";
  const matches = agents.filter(({ id }) => id.toLowerCase().startsWith(selector.toLowerCase()));
  if (!matches.length) return "未找到此会话，请用 /sessions 查看。";
  if (matches.length > 1) return `有 ${matches.length} 个会话的 ID 以此开头，请多输入几位。`;
  const { id } = matches[0];
  if (id === ctx.binding.agentId) return "已经是当前会话。";
  return await switchTo(ctx, id) ? "已切换会话，可用 /status 查看。" : "会话已变更或不可用，请重新确认。";
}
