import type { PluginClientContext } from "@getpaseo/plugin/client";
import { FeishuScreen } from "./client/feishu-screen";
import { contributeClient } from "./client/seance";
import { seanceBind } from "./shared/seance";

export default function contribute(client: PluginClientContext) {
  client.addSettingsScreen({ id: "feishu", title: "飞书", icon: "Bird", Component: FeishuScreen });
  client.addCommandCenterItem({
    id: "channel-feishu",
    title: "通灵到飞书 (Feishu séance)",
    icon: "Bird",
    keywords: ["feishu", "seance", "飞书", "通灵"],
    context: "agent",
    async onSelect({ rpc, agent, workspace, openSettings }) {
      // 静默降灵：反馈走飞书里的「🔮 已降灵」确认消息，不开任何窗口；还没连接飞书时才打开设置页
      const { configured } = await rpc(seanceBind, { agentId: agent.id, workspaceId: workspace.id, title: agent.title ?? undefined });
      if (!configured) openSettings("feishu");
    },
  });
  return contributeClient(client);
}
