import test from "node:test";
import assert from "node:assert/strict";
import { newSession } from "../server/new.ts";

const source = { id: "old", workspaceId: "work", provider: "codex", model: "m", status: "idle",
  currentModeId: "full-access", thinkingOptionId: "high" };
const NEW = "12345678-abcd";

function setup({ agent = source, create = async () => ({ id: NEW }), switchTo = async () => true } = {}) {
  const created = [], switched = [];
  const api = {
    agents: { ref: () => ({ refresh: async () => ({ agent }) }) },
    workspaces: { ref: id => ({ agents: { create: args => { created.push([id, args]); return create(); } } }) },
  };
  const ctx = { api, binding: { agentId: "old", workspaceId: "work" }, current: () => true };
  return { created, switched, run: title => newSession(ctx, title, async (_, id) => {
    switched.push(id);
    return switchTo();
  }) };
}

test("new keeps the model, permission mode and thinking level, and sends no prompt", async () => {
  const { run, created, switched } = setup();
  assert.match(await run("Fix spacing"), /已新建并切换/);
  const config = { provider: "codex/m", modeId: "full-access", thinkingOptionId: "high" };
  assert.deepEqual(created, [["work", { config, title: "Fix spacing" }]]);
  assert.deepEqual(switched, [NEW]);
});

test("new works from an unloaded session and without explicit settings", async () => {
  const { run, created } = setup({ agent: { ...source, status: "closed", currentModeId: null, thinkingOptionId: null } });
  await run("");
  assert.deepEqual(created, [["work", { config: { provider: "codex/m", modeId: undefined, thinkingOptionId: undefined } }]]);
});

test("missing models, moved sessions and invalid titles cannot start a session", async () => {
  for (const change of [{ model: null }, { workspaceId: "other" }, { archivedAt: "now" }]) {
    const { run, created } = setup({ agent: { ...source, ...change } });
    await run("");
    assert.equal(created.length, 0);
  }
  const { run, created } = setup();
  await run("a\nb");
  assert.equal(created.length, 0);
});

test("a failed creation switches nothing; a failed switch names the created session", async () => {
  const failed = setup({ create: async () => { throw Error("unavailable"); } });
  await assert.rejects(failed.run(""), /unavailable/);
  assert.equal(failed.switched.length, 0);
  for (const switchTo of [async () => false, async () => { throw Error("lost"); }]) {
    assert.match(await setup({ switchTo }).run(""), /12345678.*没有切换过去/);
  }
});
