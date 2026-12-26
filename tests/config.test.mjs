import { test } from "node:test";
import assert from "node:assert/strict";
import { loadFeishuConfig, resolveConfigPath } from "../server/config.ts";

const path = "/home/example/.paseo/feishu-seance.config.json";
const legacy = path.replace("seance", "relay");
const valid = { appId: "cli_test", appSecret: "secret-42", chatId: "oc_xxxxxxxx" };
const load = raw => loadFeishuConfig(path, () => raw);

test("prefer the explicit path, then current filename, then existing legacy file", () => {
  assert.equal(resolveConfigPath("/custom", path, legacy, () => true), "/custom");
  assert.equal(resolveConfigPath(undefined, path, legacy, () => true), path);
  assert.equal(resolveConfigPath(undefined, path, legacy, p => p === legacy), legacy);
  assert.equal(resolveConfigPath(undefined, path, legacy, () => false), path);
});

test("only a missing file means not connected", () => {
  const fail = code => loadFeishuConfig(path, () => { throw Object.assign(new Error("secret-42"), { code }); });
  assert.equal(fail("ENOENT"), null);
  for (const code of ["EACCES", "EISDIR", "EIO"]) {
    assert.throws(() => fail(code), e => e.message.includes(code) && e.message.includes(path) && !e.message.includes("secret-42"));
  }
});

test("syntax errors point to the file without printing the parser's source excerpt", () => {
  assert.throws(() => loadFeishuConfig(path, () => { throw new SyntaxError("secret-42 at line 2 column 10"); }),
    e => e.message.includes(path) && /line 2 column 10/.test(e.message) && !e.message.includes("secret-42"));
  assert.throws(() => loadFeishuConfig(path, () => JSON.parse('{"appSecret":"secret-42",broken}')),
    e => /syntax/i.test(e.message) && !e.message.includes("secret-42"));
});

test("validate the object, credentials and allowlist without logging values", () => {
  for (const raw of [null, false, 1, [], "secret-42"]) assert.throws(() => load(raw), /object/);
  for (const key of ["appId", "appSecret", "chatId"]) {
    for (const value of [undefined, null, "", "   ", 1]) {
      assert.throws(() => load({ ...valid, [key]: value }), e =>
        e.message.includes(key) && e.message.includes(path) && !e.message.includes("secret-42"));
    }
  }
  for (const list of [true, "oc_abc", null, ["  "], ["oc_a", 1]]) {
    assert.throws(() => load({ ...valid, allowedChatIds: list }), /allowedChatIds/);
  }
  for (const allowedChatIds of [undefined, [], ["oc_b"]]) {
    const raw = { ...valid, allowedChatIds, extra: "preserved" };
    assert.deepEqual(load(raw), raw);
  }
});
