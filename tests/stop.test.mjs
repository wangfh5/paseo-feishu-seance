import { test } from "node:test";
import assert from "node:assert/strict";
import { controlGate } from "../server/control.ts";
import { stopTurn } from "../server/stop.ts";

const session = { agentId: "agent-1234", workspaceId: "w", boundAt: new Date(Date.now() - 1000).toISOString() };
const event = { chat_id: "private", chat_type: "p2p", message_id: "one", create_time: String(Date.now()) };
const agent = { id: session.agentId, workspaceId: "w", status: "running", activeTurn: { startedAt: session.boundAt } };
const context = { binding: session, sentAt: Date.now(), current: () => true,
  api: { agents: { ref: () => ({ refresh: async () => ({ agent }) }) } } };

test("stop uses only the refreshed bound ID, never input from Feishu", async () => {
  const calls = [];
  assert.match(await stopTurn(context, async id => calls.push(id)), /已请求停止/);
  assert.deepEqual(calls, [session.agentId]);
});

test("idle, stale and re-bound sessions do not invoke the CLI", async () => {
  let calls = 0;
  const stop = async () => calls++;
  await stopTurn({ ...context, current: () => false }, stop);
  await stopTurn({ ...context, sentAt: 0 }, stop);
  const idle = { ...agent, status: "idle", activeTurn: null };
  const api = { agents: { ref: () => ({ refresh: async () => ({ agent: idle }) }) } };
  assert.match(await stopTurn({ ...context, api }, stop), /空闲/);
  assert.equal(calls, 0);
});

test("CLI failures give an actionable reply with no raw error details", async () => {
  const reply = await stopTurn(context, async () => { throw new Error("secret"); });
  assert.match(reply, /CLI/);
  assert.doesNotMatch(reply, /secret/);
});

test("control commands require a fresh event in the target private chat", async () => {
  const gate = controlGate(0);
  let calls = 0;
  const run = msg => gate(msg, "private", context.api, session, () => true, async () => String(++calls));
  for (const bad of [{ chat_id: "other" }, { chat_type: "group" }, { create_time: "1" }, { message_id: "" }]) {
    await run({ ...event, ...bad });
  }
  assert.equal(calls, 0);
  assert.equal(await run(event), "1");
  await run(event);
  assert.equal(calls, 1);
});
