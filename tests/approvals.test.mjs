import test from "node:test";
import assert from "node:assert/strict";
import { mobileCards, toolPrompt } from "../server/approvals.ts";

const request = { id: "r", kind: "tool", title: "Read README.md", name: "read" };
const event = {
  context: { open_message_id: "msg", open_chat_id: "peer" },
  operator: { open_id: "owner" },
  action: { tag: "button", value: { choice: "allow" } },
};

function fixture(checkOwner = async () => true) {
  const answers = [], edits = [];
  let time = 10;
  const binding = { agentId: "a", workspaceId: "w" };
  const agent = { id: "a", workspaceId: "w", pendingPermissions: [request] };
  const handle = { refresh: async () => ({ agent }), respondToPermission: async data => answers.push(data) };
  const cards = mobileCards({
    send: async () => "msg", update: async (_, text) => edits.push(text), now: () => time,
    getBinding: () => binding, getAgent: () => handle, checkOwner,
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
    const click = choice === "allow" ? event : { ...event, action: { tag: "button", name: "deny", form_value: {} } };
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

test("Codex command and file approvals can decline or cancel without inventing a session grant", () => {
  for (const name of ["CodexBash", "CodexFileChange"]) {
    const prompt = toolPrompt({ ...request, provider: "codex", name, description: "Review the requested operation" });
    assert.match(JSON.stringify(prompt.card), /拒绝并取消/);
    assert.match(JSON.stringify(prompt.card), /Review the requested operation/);
    assert.deepEqual(prompt.read({ value: { choice: "cancel" } }).response, { behavior: "deny", interrupt: true });
  }
  assert.equal(typeof toolPrompt(request).read({ value: { choice: "cancel" } }), "string");
  assert.deepEqual(toolPrompt(request).read({ form_value: { reason: "Use the existing file" } }).response,
    { behavior: "deny", message: "Use the existing file" });
});

test("native actions need a second opt-in, preserve provider labels and resolve only offered IDs", () => {
  const actions = [
    { id: "once", label: "Allow once", behavior: "allow" },
    { id: "always", label: "Always allow", behavior: "allow" },
    { id: "reject", label: "Deny", behavior: "deny" },
  ];
  const native = { ...request, actions };
  assert.equal(toolPrompt(native), null);
  const prompt = toolPrompt(native, true);
  const buttons = prompt.card.body.elements.filter(e => e.tag === "button");
  assert.deepEqual(buttons.map(b => b.text.content), actions.map(a => a.label));
  assert.ok(buttons[1].confirm);
  for (const [index, button] of buttons.entries()) {
    const result = prompt.read({ value: { ...button.behaviors[0].value, selectedActionId: "forged", behavior: "allow" } });
    assert.deepEqual(result.response, { behavior: actions[index].behavior, selectedActionId: actions[index].id });
  }
  for (const choice of ["allow", "always", "native-99", "__proto__"]) {
    assert.equal(typeof prompt.read({ value: { choice } }), "string");
  }
  assert.equal(toolPrompt({ ...native, actions: [actions[0], actions[0]] }, true), null);
  assert.equal(toolPrompt({ ...native, actions: [{ id: "oops" }] }, true), null);
});

test("plan approvals require explicit actions and a complete visible plan", () => {
  const plan = { ...request, kind: "plan", input: { plan: "Run tests" },
    actions: [{ id: "implement", label: "Implement", behavior: "allow" }] };
  assert.equal(toolPrompt(plan), null);
  assert.equal(toolPrompt({ ...plan, input: {} }, true), null);
  assert.match(JSON.stringify(toolPrompt(plan, true).card), /Run tests/);
  assert.equal(toolPrompt({ ...plan, input: { plan: "x".repeat(30000) } }, true), null);
});

test("re-check ownership, binding and request contents before responding", async () => {
  for (const invalidate of [
    f => { f.agent.pendingPermissions = [{ ...request, title: "Changed" }]; },
    f => { f.agent.workspaceId = "different"; },
    f => { f.agent.status = "closed"; },
    f => { f.cards.clear({ ...f.binding }); },
    f => f.expire(),
  ]) {
    const f = fixture();
    await f.show();
    f.cards.click(event);
    invalidate(f);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.answers.length, 0);
  }
  const f = fixture(async () => { throw new Error("unavailable"); });
  await f.show();
  f.cards.click(event);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.answers.length, 0);
  assert.equal(f.cards.click(event).toast.type, "error");
});

test("Feishu SDK dispatches a v2 card callback without network access", async () => {
  const { EventDispatcher } = await import("@larksuiteoapi/node-sdk");
  const f = fixture();
  await f.show();
  const dispatcher = new EventDispatcher({}).register({ "card.action.trigger": f.cards.click });
  const result = await dispatcher.invoke({
    schema: "2.0", header: { event_type: "card.action.trigger" }, event,
  });
  assert.equal(result.toast.type, "info");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.answers, [{ requestId: "r", response: { behavior: "allow" } }]);
});
