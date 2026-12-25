import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Control } from "./control";

// The plugin SDK exposes send() but no cancel operation on an agent handle.
// The CLI exits with 0 even if the daemon refuses, so check which agents it reports as stopped.
async function interrupt(id: string): Promise<boolean> {
  const home = process.env.PASEO_HOME || join(homedir(), ".paseo");
  const { stdout } = await promisify(execFile)("paseo", ["agent", "stop", id, "--json", "--home", home], { timeout: 10_000 });
  return JSON.parse(stdout).agentIds.includes(id);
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
    return await stop(agentId)
      ? "已停止当前任务，通灵保持连接。"
      : "没有停下任务，它可能刚好结束，也可能仍在运行。请用桌面端确认。";
  } catch {
    return "未能确认停止，请检查主机上的 Paseo CLI 或在桌面端停止任务。";
  }
}
