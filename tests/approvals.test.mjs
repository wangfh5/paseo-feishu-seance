import test from "node:test";
import assert from "node:assert/strict";
import { mobileCards, toolPrompt } from "../server/approvals.ts";

const request = { id: "r", kind: "tool", title: "Read README.md", name: "read" };
const event = {
  context: { open_message_id: "msg", open_chat_id: "peer" },
  operator: { open_id: "owner" },
  action: { tag: "button", value: { choice: "allow" } },
};

function fixture() {
  const answers = [], edits = [];
  let time = 10;
  const binding = { agentId: "a", workspaceId: "w" };
  const agent = { id: "a", workspaceId: "w", pendingPermissions: [request] };
  const handle = { refresh: async () => ({ agent }), respondToPermission: async data => answers.push(data) };
  const cards = mobileCards({
    send: async () => "msg", update: async (_, text) => edits.push(text), now: () => time,
    getBinding: () => binding, getAgent: () => handle, checkOwner: async () => true,
  });
  const show = () => cards.show(binding, request, toolPrompt(request), "peer", "owner");
  return { answers, edits, binding, agent, cards, show, expire: () => { time += 301000; } };
}

test("simple tools offer two buttons and no persistent grant", () => {
  const prompt = toolPrompt(request);
  assert.match(JSON.stringify(prompt.card), /允许一次/);
  assert.match(JSON.stringify(prompt.card), /拒绝/);
  assert.equal(toolPrompt({ ...request, actions: [{ id: "always" }] }), null);
  assert.equal(toolPrompt({ ...request, kind: "plan" }), null);
});

test("one decision per message even if the callback is retried", async () => {
  for (const choice of ["allow", "deny"]) {
    const f = fixture();
    await f.show();
    const click = { ...event, action: { tag: "button", value: { choice } } };
    assert.equal(f.cards.click(click).toast.type, "info");
    f.cards.click(click);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(f.answers, [{ requestId: "r", response: { behavior: choice } }]);
    assert.equal(f.edits.length, 1);
    assert.equal(f.cards.click(click).toast.type, "error");
  }
});

test("wrong user, chat, card, invalid action and stale requests are rejected", async () => {
  const f = fixture();
  await f.show();
  for (const change of [
    { operator: { open_id: "other" } },
    { context: { ...event.context, open_chat_id: "group" } },
    { context: { ...event.context, open_message_id: "copy" } },
    { action: { tag: "button", value: { choice: "always" } } },
  ]) assert.equal(f.cards.click({ ...event, ...change }).toast.type, "error");
  f.agent.pendingPermissions = [];
  f.cards.click(event);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.answers.length, 0);
  const expired = fixture();
  await expired.show();
  expired.expire();
  assert.equal(expired.cards.click(event).toast.type, "error");
  const resolved = fixture();
  await resolved.show();
  resolved.cards.resolve("r");
  assert.equal(resolved.cards.click(event).toast.type, "error");
});
