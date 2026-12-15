import assert from "node:assert/strict";
import test from "node:test";
import { sessions } from "../server/sessions.ts";

const here = { id: "11111111-aaaa", workspaceId: "w", title: "here" };
const other = { id: "22222222-bbbb", workspaceId: "w", title: "second" };
const hidden = { ...other, id: "33333333-cccc", title: "private", workspaceId: "another" };

function setup(rows, current = () => true) {
  const calls = [];
  const list = async ({ page }) => {
    const start = Number(page.cursor ?? 0);
    return { entries: rows.slice(start, start + 2).map(agent => ({ agent })),
      pageInfo: { nextCursor: start + 2 < rows.length ? String(start + 2) : null } };
  };
  const ctx = { binding: { workspaceId: "w", agentId: here.id }, current, api: { agents: { list } } };
  const run = arg => sessions(ctx, arg, async (_, id) => { calls.push(id); return "switched"; });
  return { calls, run };
}

test("list across pages, excluding other workspaces, archived and closed sessions", async () => {
  const { run } = setup([here, hidden, { ...hidden, workspaceId: "w", archivedAt: "now" },
    { ...hidden, workspaceId: "w", status: "closed" }, other]);
  const listing = await run("");
  assert.match(listing, /here/);
  assert.match(listing, /second/);
  assert.doesNotMatch(listing, /private/);
});

test("switch accepts a unique prefix and refuses ambiguous, unknown and current sessions", async () => {
  const { run, calls } = setup([here, other, { ...other, id: "22222222-cccc" }, hidden]);
  for (const arg of ["22222222", hidden.id, here.id, "missing"]) await run(arg);
  assert.deepEqual(calls, []);
  assert.equal(await run("22222222-b"), "switched");
  assert.deepEqual(calls, [other.id]);
});

test("a desktop rebind while listing invalidates the selection", async () => {
  const { run, calls } = setup([other], () => false);
  await run(other.id);
  assert.deepEqual(calls, []);
});
