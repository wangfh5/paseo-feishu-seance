import type { Control } from "./control";

export async function sessions(
  ctx: Control,
  selector: string,
  switchTo: (ctx: Control, id: string) => Promise<string>,
): Promise<string> {
  const rows: { id: string; title: string | null }[] = [];
  let cursor: string | undefined;
  do {
    const result = await ctx.api.agents.list({ scope: "active", page: { limit: 100, cursor } });
    if (!ctx.current()) return "通灵已变更，请重新查看会话。";
    for (const { agent } of result.entries) {
      if (agent.workspaceId === ctx.binding.workspaceId && !agent.archivedAt &&
          agent.status !== "closed" && !agent.providerUnavailable) {
        rows.push({ id: agent.id, title: agent.title });
      }
    }
    cursor = result.pageInfo.nextCursor ?? undefined;
  } while (cursor);

  if (!selector) {
    if (rows.length === 0) return "当前工作区没有可切换的会话。";
    const lines = rows.slice(0, 30).map(({ id, title }) => {
      let length = 8;
      while (length < id.length && rows.some(row => row.id !== id && row.id.startsWith(id.slice(0, length)))) length++;
      const label = (title || "未命名").replace(/[\r\n<>]/g, " ").slice(0, 60);
      return `\`${id.slice(0, length)}\` ${label}${id === ctx.binding.agentId ? "（当前）" : ""}`;
    });
    if (rows.length > lines.length) lines.push(`仅显示前 ${lines.length} 个，共 ${rows.length} 个会话。`);
    return ["**当前工作区** · /switch 会话ID", ...lines].join("\n");
  }

  const exact = rows.find(row => row.id === selector);
  const matches = exact ? [exact] : rows.filter(row => row.id.startsWith(selector));
  if (!matches.length) return "未找到此会话，请用 /sessions 查看。";
  if (matches.length > 1) return "会话 ID 不唯一，请输入更长的前缀。";
  const id = matches[0].id;
  if (id === ctx.binding.agentId) return "已经是当前会话。";
  return switchTo(ctx, id);
}
