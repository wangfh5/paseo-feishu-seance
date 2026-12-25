import type { Control } from "./control";

export async function newSession(
  ctx: Control,
  title: string,
  switchTo: (ctx: Control, id: string) => Promise<boolean>,
): Promise<string> {
  if (title.length > 100 || /[\r\n]/.test(title)) return "请使用 100 个字符以内的单行标题。";
  const { api, binding, current } = ctx;
  const agent = (await api.agents.ref(binding.agentId).refresh())?.agent;
  if (!current() || !agent || agent.id !== binding.agentId || agent.workspaceId !== binding.workspaceId ||
      agent.archivedAt || agent.providerUnavailable) {
    return "当前会话已变更或不可用，请用 /status 确认。";
  }
  if (!agent.model) return "当前会话尚未确定模型，请在 Paseo 中选择模型。";

  // The new session works like the current one; its tools and environment are not copied.
  const { id } = await api.workspaces.ref(binding.workspaceId).agents.create({
    config: {
      provider: `${agent.provider}/${agent.model}`,
      modeId: agent.currentModeId ?? undefined,
      thinkingOptionId: agent.thinkingOptionId ?? undefined,
    },
    ...(title ? { title } : {}),
  });
  // From here on the session exists, so a failure must say which one it is.
  const switched = await switchTo(ctx, id).catch(() => false);
  return switched
    ? "已新建并切换会话，直接发消息即可开始。"
    : `会话 \`${id.slice(0, 8)}\` 已创建，但没有切换过去。可用 /switch ${id.slice(0, 8)} 重试，或在 Paseo 中查看。`;
}
