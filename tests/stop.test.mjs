import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { controlGate } from "../server/control.ts";
import { stopTurn } from "../server/stop.ts";

const session = { agentId: "agent-1234", workspaceId: "w", boundAt: new Date(Date.now() - 1000).toISOString() };
const event = { chat_id: "private", chat_type: "p2p", message_id: "one", create_time: String(Date.now()) };
const agent = { id: session.agentId, workspaceId: "w", status: "running", activeTurn: { startedAt: session.boundAt } };
const context = { binding: session, sentAt: Date.now(), current: () => true,
  api: { agents: { ref: () => ({ refresh: async () => ({ agent }) }) } } };

test("stop uses only the refreshed bound ID, never input from Feishu", async () => {
  const calls = [];
  assert.match(await stopTurn(context, async id => { calls.push(id); return true; }), /已停止/);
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
  for (const bad of [{ chat_id: "other" }, { chat_type: "group" }, { create_time: "1" }]) {
    await run({ ...event, ...bad });
  }
  assert.equal(calls, 0);
  assert.equal(await run(event), "1");
});

test("success is reported only when the CLI lists the agent as stopped", async () => {
  const dir = mkdtempSync(join(tmpdir(), "seance-stop-"));
  const path = process.env.PATH;
  const fakeCli = output => {
    writeFileSync(join(dir, "paseo"), `#!/bin/sh\necho '${JSON.stringify(output)}'\n`);
    chmodSync(join(dir, "paseo"), 0o755);
  };
  process.env.PATH = dir + delimiter + path;
  try {
    fakeCli({ stoppedCount: 1, agentIds: [session.agentId] });
    assert.match(await stopTurn(context), /已停止/);
    // A refused cancellation still exits with 0.
    fakeCli({ stoppedCount: 0, agentIds: [] });
    assert.match(await stopTurn(context), /没有停下/);
  } finally {
    process.env.PATH = path;
    rmSync(dir, { recursive: true });
  }
});

test("commands before the plugin reaches Paseo say so", async () => {
  assert.match(await controlGate(0)(event, "private", null, session, () => true, async () => "ran"), /打开 Paseo/);
});
