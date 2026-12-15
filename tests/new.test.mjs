import test from "node:test";
import assert from "node:assert/strict";
import { newSession } from "../server/new.ts";

const source = { id: "old", workspaceId: "work", provider: "codex", model: "m", currentModeId: "full-access" };

function setup(agent = source, create = async () => ({ id: "new" })) {
  const created = [], switched = [];
  let current = true;
  const api = {
    agents: { ref: () => ({ refresh: async () => ({ agent }) }) },
    workspaces: { ref: id => ({ agents: { create: args => {
      created.push([id, args]);
      return create(() => { current = false; });
    } } }) },
  };
  const ctx = { api, binding: { agentId: "old", workspaceId: "work" }, current: () => current };
  return { created, switched, run: title => newSession(ctx, title, async (_, id) => {
    switched.push(id);
    return "ok";
  }) };
}

test("new opens a blank workspace session without copying access grants or sending a prompt", async () => {
  const { run, created, switched } = setup();
  assert.equal(await run("Fix spacing"), "ok");
  assert.deepEqual(created, [["work", { config: { provider: "codex/m" }, title: "Fix spacing" }]]);
  assert.deepEqual(switched, ["new"]);
});

test("missing models, moved sessions and invalid titles cannot start a session", async () => {
  for (const change of [{ model: null }, { workspaceId: "other" }, { archivedAt: "now" }]) {
    const { run, created } = setup({ ...source, ...change });
    await run("");
    assert.equal(created.length, 0);
  }
  const { run, created } = setup();
  await run("a\nb");
  assert.equal(created.length, 0);
});

test("creation errors and concurrent desktop changes leave the binding alone", async () => {
  const failed = setup(source, async () => { throw Error("unavailable"); });
  await assert.rejects(failed.run(""), /unavailable/);
  assert.equal(failed.switched.length, 0);
  const race = setup(source, async rebind => { rebind(); return { id: "new" }; });
  await race.run("");
  assert.equal(race.switched.length, 0);
});
