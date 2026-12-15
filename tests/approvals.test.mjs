import test from "node:test";
import assert from "node:assert/strict";
import { mobileApprovals } from "../server/approvals.ts";

const request = { id: "request-1", kind: "tool", name: "read", title: "Read README.md" };
function setup(enabled = true, pending = request) {
  let now = 1000;
  const answers = [];
  const approvals = mobileApprovals(enabled, () => now);
  const binding = { agentId: "a", workspaceId: "w" };
  const agent = { id: "a", workspaceId: "w", pendingPermissions: pending ? [pending] : [] };
  const handle = { refresh: async () => ({ agent }), respondToPermission: async value => answers.push(value) };
  const ctx = { binding, current: () => true, api: { agents: { ref: () => handle } } };
  const notify = (req = request) => approvals.notice(binding, req);
  const code = (req = request) => notify(req).match(/\/approve ([0-9a-f]{12})/)[1];
  const answer = (token, behavior = "allow") => approvals.reply(ctx, token, behavior);
  return { ctx, answers, notify, answer, code, approvals, expire: () => { now += 300_001; } };
}

test("disabled by default and no mobile approvals for questions or custom actions", async () => {
  const off = setup(false);
  assert.doesNotMatch(off.notify(), /\/approve/);
  await off.answer("000000000000");
  assert.deepEqual(off.answers, []);
  const { notify } = setup();
  for (const change of [{ kind: "plan" }, { kind: "question" }, { actions: [{ id: "allow_always" }] }]) {
    assert.doesNotMatch(notify({ ...request, ...change }), /\/approve/);
  }
});

test("one token resolves only its pending request and cannot be replayed", async () => {
  for (const behavior of ["allow", "deny"]) {
    const { code, answer, answers } = setup();
    const token = code();
    await Promise.all([answer(token, behavior), answer(token, behavior)]);
    assert.deepEqual(answers, [{ requestId: request.id, response: { behavior } }]);
  }
});

test("expired, resolved, unbound, changed and missing requests fail closed", async () => {
  for (const scenario of ["expired", "resolved", "binding", "changed", "missing", "stale"]) {
    const pending = scenario === "missing" ? null : scenario === "changed" ? { ...request, title: "other" } : request;
    const { ctx, code, expire, approvals, answers, answer } = setup(true, pending);
    const token = code();
    if (scenario === "expired") expire();
    if (scenario === "resolved") approvals.resolve(request.id);
    if (scenario === "binding") ctx.binding = { ...ctx.binding };
    if (scenario === "stale") ctx.current = () => false;
    await answer(token);
    assert.deepEqual(answers, [], scenario);
  }
});
