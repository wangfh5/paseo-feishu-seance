import assert from "node:assert/strict";
import test from "node:test";
import { mobileCards } from "../server/approvals.ts";
import { questionPrompt } from "../server/questions.ts";

const q = { question: "Choose a color", header: "Color", isOther: true, options: [
  { label: "Red", description: "warm" }, { label: "Blue" },
] };
const multi = { ...q, header: "Tags", question: "Pick tags", multiSelect: true };
const make = (questions, id = "r") => ({ id, kind: "question", input: { questions } });
const submit = form_value => ({ tag: "button", name: "submit", form_value });
const skip = { tag: "button", value: { choice: "skip" } };

test("show visible options, custom text, submit and skip in a single card", () => {
  const prompt = questionPrompt(make([q, multi]));
  const [form, cancel] = prompt.card.body.elements;
  assert.equal(form.tag, "form");
  assert.equal(form.elements.filter(item => item.tag === "checker").length, 4);
  assert.equal(form.elements.filter(item => item.tag === "input").length, 2);
  assert.equal(form.elements.at(-1).form_action_type, "submit");
  assert.equal(cancel.behaviors[0].value.choice, "skip");
  assert.match(JSON.stringify(form), /warm/);
  assert.match(JSON.stringify(form), /其他/);
});

test("match Paseo answer keys, single text replaces, multiple text appends", () => {
  const prompt = questionPrompt(make([q, multi]));
  const result = prompt.read(submit({ q0_1: true, other0: " Green ", q1_0: true, q1_1: true, other1: "Extra" }));
  assert.deepEqual(result.response.updatedInput.answers, {
    Color: "Green", "Choose a color": "Green", Tags: "Red, Blue, Extra", "Pick tags": "Red, Blue, Extra",
  });
  assert.equal(result.response.behavior, "allow");
  assert.equal(prompt.read(skip).response.behavior, "deny");
  assert.equal(questionPrompt(make([q])).read(submit({ q0_1: true })).response.updatedInput.answers.Color, "Blue");
});

test("incomplete, malformed or ambiguous selections keep the request pending", () => {
  const prompt = questionPrompt(make([q]));
  for (const fields of [{}, { q0_0: true, q0_1: true }, { q0_1: "maybe" }, { q0_0: true, q0_9: true }]) {
    assert.equal(typeof prompt.read(submit(fields)), "string");
  }
  assert.equal(questionPrompt(make([])), null);
  assert.equal(questionPrompt(make([{ ...q, isSecret: true }])), null);
  const locked = questionPrompt(make([{ ...q, isOther: false }]));
  assert.equal(typeof locked.read(submit({ other0: "not allowed" })), "string");
  const free = questionPrompt(make([{ ...q, options: [], allowEmpty: true }]));
  assert.equal(free.read(submit({ other0: "free" })).response.updatedInput.answers.Color, "free");
  assert.equal(free.read(submit({})).response.updatedInput.answers.Color, "");
  assert.deepEqual(free.read(skip).response.updatedInput.answers, { Color: "", "Choose a color": "" });
  assert.equal(typeof prompt.read({ ...submit({ q0_0: true }), value: { choice: "forged" } }), "string");
});

test("two pending requests on one agent can be answered out of order or skipped independently", async () => {
  const binding = { agentId: "a", workspaceId: "w" };
  const pendingPermissions = [make([q], "first"), make([q], "second")];
  const answers = [], receipts = [];
  let serial = 0;
  const cards = mobileCards({
    send: async () => String(++serial), update: async (id, text) => receipts.push([id, text]),
    getBinding: () => binding, checkOwner: async () => true,
    getAgent: () => ({
      refresh: async () => ({ agent: { id: "a", workspaceId: "w", pendingPermissions } }),
      respondToPermission: async input => answers.push(input),
    }),
  });
  for (const req of pendingPermissions) await cards.show(binding, req, questionPrompt(req), "chat", "me");
  const click = (id, action) => cards.click({ context: { open_chat_id: "chat", open_message_id: id },
    operator: { open_id: "me" }, action }).toast.type;
  assert.equal(click("2", submit({})), "error");
  assert.equal(click("2", skip), "info");
  assert.equal(click("2", skip), "error");
  assert.equal(click("1", submit({ q0_0: true })), "info");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(answers.map(x => [x.requestId, x.response.behavior]), [["second", "deny"], ["first", "allow"]]);
  assert.equal(receipts.length, 2);
});
