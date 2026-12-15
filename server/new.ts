import type { Control } from "./control";

export async function newSession(
  ctx: Control,
  title: string,
  switchTo: (ctx: Control, id: string) => Promise<string>,
): Promise<string> {
  if (title.length > 100 || /[\r\n]/.test(title)) return "请使用 100 个字符以内的单行标题。";
  const { api, binding, current } = ctx;
  const agent = (await api.agents.ref(binding.agentId).refresh())?.agent;
  if (!current() || !agent || agent.id !== binding.agentId || agent.workspaceId !== binding.workspaceId ||
      agent.archivedAt || agent.providerUnavailable || agent.status === "closed") {
    return "当前会话已变更或不可用，请用 /status 确认。";
  }
  if (!agent.model) return "当前会话尚未确定模型，请在 Paseo 中选择模型。";

  // Use workspace placement and provider defaults. Never copy permissions, tools or environment.
  const workspace = api.workspaces.ref(binding.workspaceId);
  const next = await workspace.agents.create({
    config: { provider: `${agent.provider}/${agent.model}` },
    ...(title ? { title } : {}),
  });
  if (!current()) return "会话已创建，但通灵已变更。请在 Paseo 中查看新会话。";
  return switchTo(ctx, next.id);
}
