import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Control } from "./control";

// The plugin SDK exposes send() but no cancel operation on an agent handle.
async function interrupt(id: string) {
  const home = process.env.PASEO_HOME || join(homedir(), ".paseo");
  await promisify(execFile)("paseo", ["agent", "stop", id, "--home", home], { timeout: 10_000 });
}

export async function stopTurn({ api, binding, current, sentAt }: Control, stop = interrupt) {
  const { agentId, workspaceId } = binding;
  const snapshot = await api.agents.ref(agentId).refresh();
  const agent = snapshot?.agent;
  if (!current() || !agent || agent.id !== agentId || agent.workspaceId !== workspaceId || agent.archivedAt
      || !/^[a-zA-Z0-9][a-zA-Z0-9_-]+$/.test(agentId)) return "会话已变更，请用 /status 确认。";
  if (!agent.activeTurn && agent.status !== "running") return "当前会话空闲，没有需要停止的任务。";
  const started = agent.activeTurn?.startedAt;
  if (started && Date.parse(started) > sentAt) return "任务已切换，请重新发送 /stop。";
  try {
    await stop(agentId);
    return "已请求停止当前任务，通灵保持连接。";
  } catch {
    return "未能确认停止，请检查主机上的 Paseo CLI 或在桌面端停止任务。";
  }
}
