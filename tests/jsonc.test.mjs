import test from "node:test";
import assert from "node:assert/strict";
import { parseConfigText } from "../server/jsonc.ts";

test("standard JSON and commented configuration produce the same fields", () => {
  const expected = { appId: "x", appSecret: "https://example.org/*key*/", allowedChatIds: ["oc_a"] };
  assert.deepEqual(parseConfigText(JSON.stringify(expected)), expected);
  assert.deepEqual(parseConfigText(`{
    // comment
    "appId": "x", /* block
      comment */
    "appSecret": "https://example.org/*key*/",
    "allowedChatIds": ["oc_a",], // optional
  }`), expected);
});

test("never use partial parser results or include source in syntax errors", () => {
  for (const input of ["", "// empty", "{ a: 1 }", "{\"a\":1} garbage", "{/* unclosed", "[1,,2]"]) {
    assert.throws(() => parseConfigText(input), SyntaxError);
  }
  assert.throws(() => parseConfigText('{\r\n  "appSecret": "secret-42",\r\n  "chatId": }'), error =>
    error instanceof SyntaxError && /line 3 column 13/.test(error.message) && !error.message.includes("secret-42"));
});
