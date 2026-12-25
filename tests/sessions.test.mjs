import assert from "node:assert/strict";
import test from "node:test";
import { listSessions, switchSession } from "../server/sessions.ts";

const agent = (id, title, extra) => ({ id, title, workspaceId: "w", status: "idle", labels: {},
  createdAt: "2026-01-01T00:00:00Z", lastUserMessageAt: null, ...extra });
const here = agent("11111111-aaaa", "here", { status: "running" });
const other = agent("22222222-bbbb", "second", { lastUserMessageAt: "2026-01-03T00:00:00Z" });
const asleep = agent("33333333-cccc", "asleep", { status: "closed", lastUserMessageAt: "2026-01-02T00:00:00Z" });
const child = agent("44444444-dddd", "helper", { labels: { "paseo.parent-agent-id": here.id } });
const elsewhere = agent("55555555-eeee", "private", { workspaceId: "another" });
const archived = agent("66666666-ffff", "archived", { archivedAt: "now" });

function setup(rows, { current = () => true, agentId = here.id } = {}) {
  const calls = [];
  const list = async ({ page }) => {
    const start = Number(page.cursor ?? 0);
    return { entries: rows.slice(start, start + 2).map(agent => ({ agent })),
      pageInfo: { nextCursor: start + 2 < rows.length ? String(start + 2) : null } };
  };
  const ctx = { binding: { workspaceId: "w", agentId }, current, api: { agents: { list } } };
  return { calls, list: (arg = "") => listSessions(ctx, arg),
    pick: arg => switchSession(ctx, arg, async (_, id) => { calls.push(id); return "switched"; }) };
}
const everything = [here, elsewhere, archived, child, asleep, other];

test("list the workspace's sessions, latest first, including unloaded ones", async () => {
  const listing = await setup(everything).list();
  assert.match(listing, /`2222` second\n`3333` asleep\n`1111` here（当前，运行中）/);
  assert.doesNotMatch(listing, /private|archived|helper/);
  assert.match(listing, /另有 1 个子 agent/);
});

test("subagents are listed on request, or when one is the current session", async () => {
  for (const arg of ["all", "All"]) assert.match(await setup(everything).list(arg), /helper（子 agent）/);
  assert.match(await setup(everything, { agentId: child.id }).list(), /helper（当前，子 agent）/);
  assert.match(await setup(everything).list("extra"), /用法/);
});

test("switch accepts any unique prefix and refuses ambiguous, unknown and current sessions", async () => {
  const { pick, calls } = setup([...everything, agent("2222aaaa-1111", "third")]);
  assert.match(await pick("2222"), /多输入几位/);
  for (const arg of [elsewhere.id, archived.id, here.id, "missing"]) await pick(arg);
  assert.deepEqual(calls, []);
  for (const arg of ["22222", "33", "2222A", "4"]) assert.equal(await pick(arg), "switched");
  assert.deepEqual(calls, [other.id, asleep.id, "2222aaaa-1111", child.id]);
  assert.match(await pick(""), /当前工作区的会话/);
});

test("listed prefixes are long enough to be unique", async () => {
  assert.match(await setup([here, other, agent("2222aaaa-1111", "third")]).list(), /`22222` second[\s\S]*`2222a` third/);
});

test("a desktop rebind while listing invalidates the selection", async () => {
  const { pick, calls } = setup([other], { current: () => false });
  await pick(other.id);
  assert.deepEqual(calls, []);
});
