import assert from "node:assert/strict";
import test from "node:test";
import { dispatchCommand } from "../server/commands.ts";

const commands = { status: { usage: "/status 查看当前会话", run: () => "active" } };

test("help lists the registered commands without running them", async () => {
  const help = await dispatchCommand("/help", commands);
  assert.match(help, /\/status 查看当前会话/);
  assert.match(help, /\/help/);
  assert.match(help, /打断/);
});

test("exact command matches and arguments stay out of the prompt path", async () => {
  assert.equal(await dispatchCommand(" /status ", commands), "active");
  assert.match(await dispatchCommand("/status extra", commands), /用法/);
  for (const text of ["/statuspage", "explain /help", "/model", "/constructor", ""]) {
    assert.equal(await dispatchCommand(text, commands), undefined);
  }
});

test("text after a command is reported as not forwarded", async () => {
  assert.match(await dispatchCommand("/status fix this", commands), /没有发给 agent/);
  assert.match(await dispatchCommand("/help me", commands), /没有发给 agent/);
  assert.doesNotMatch(await dispatchCommand("/help", commands), /没有发给 agent/);
});

test("command names ignore case and accept a full-width slash", async () => {
  assert.equal(await dispatchCommand("/Status", commands), "active");
  assert.equal(await dispatchCommand("／status", commands), "active");
  assert.match(await dispatchCommand("/HELP", commands), /飞书通灵/);
  assert.equal(await dispatchCommand("/Users/me/a.py 报错", commands), undefined);
});

test("a caption with attachments is still a prompt", async () => {
  assert.equal(await dispatchCommand("/help", commands, true), undefined);
});
