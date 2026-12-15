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

test("a caption with attachments is still a prompt", async () => {
  assert.equal(await dispatchCommand("/help", commands, true), undefined);
});
