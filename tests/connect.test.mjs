import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { CHAT, OWNER, SECRET, fake, temporaryConfig, until } from "./fake-lark.mjs";

process.env.FEISHU_SEANCE_CONFIG = temporaryConfig();
const statePath = join(dirname(process.env.FEISHU_SEANCE_CONFIG), "feishu-seance.state.json");
const output = [];
for (const method of ["log", "error"]) console[method] = (...args) => output.push(args.map(String).join(" "));
const seance = await import("../server/seance.ts");

const prompts = [];
let emit;
const paseo = {
  agents: {
    subscribe: () => () => {},
    list: async () => ({ entries: [] }),
    ref: (id) => ({
      timeline: { subscribe: (listener) => ((emit = listener), () => (emit = null)) },
      send: async (text) => prompts.push([id, text]),
    }),
  },
  workspaces: { subscribe: () => () => {}, list: async () => ({}) },
};
const bind = () => seance.handleBind({ agentId: "a1", workspaceId: "w1", title: "Fix" }, { paseo });
const texts = () => fake.sent.map(({ content }) => {
  const parsed = JSON.parse(content);
  return parsed.text ?? parsed.body.elements[0].content;
});
async function connect(existing, app) {
  assert.deepEqual(await seance.handleFeishuConnect({ existing }), {});
  fake.scan({ open_id: OWNER }, app);
  await until(() => !seance.handleFeishuStatus().setup);
}
let count = 0;
const receive = (socket, text, open_id = OWNER, chat_id = CHAT) => socket.receive({
  sender: { sender_id: { open_id } },
  message: { chat_id, chat_type: "p2p", message_type: "text", message_id: `in_${++count}`, content: JSON.stringify({ text }) },
});

test("connect, hold a séance, disconnect during it, and connect another app without a reload", async () => {
  // Without a config a séance does not start, and the client is told why.
  assert.deepEqual(bind(), { ok: false, configured: false });
  assert.equal(seance.handleStatus({}, { paseo }).binding, null);
  assert.equal(fake.sockets.length, 0);

  await connect(false, "cli_one");
  assert.equal(fake.sockets.length, 0); // online only during a séance
  assert.deepEqual(bind(), { ok: true, configured: true });
  const [first] = fake.sockets;
  assert.ok(first.open);
  assert.equal(seance.handleFeishuStatus().seance, "Fix");

  await receive(first, "from someone else", "ou_other");
  await receive(first, "from another chat", OWNER, "oc_group");
  assert.deepEqual(prompts, []);
  await receive(first, "hello");
  assert.deepEqual(prompts, [["a1", "hello"]]);

  // Half a reply is written when the app is disconnected.
  emit({ agentId: "a1", event: { type: "timeline", item: { type: "assistant_message", messageId: "m1", text: "old reply" } } });
  assert.match((await seance.handleFeishuConnect({ existing: false })).error, /先断开/);
  assert.deepEqual(await seance.handleFeishuDisconnect(), {});
  assert.equal(first.open, false);
  assert.equal(emit, null);
  assert.equal(fake.sent.at(-1).app, "cli_one");
  assert.match(texts().at(-1), /已归位：飞书已断开/);
  assert.equal(readFileSync(statePath, "utf8"), "null");
  assert.equal(existsSync(process.env.FEISHU_SEANCE_CONFIG), false);
  assert.deepEqual(bind(), { ok: false, configured: false });

  await connect(true, "cli_two");
  const before = fake.sent.length;
  bind();
  assert.equal(fake.sockets.length, 2);
  assert.equal(fake.sockets[1].options.appId, "cli_two");
  await receive(first, "late message from the old app's connection");
  await until(() => fake.sent.length > before);
  emit({ agentId: "a1", event: { type: "timeline", item: { type: "assistant_message", messageId: "m2", text: "new reply" } } });
  emit({ agentId: "a1", event: { type: "turn_completed" } });
  await until(() => texts().includes("new reply"));
  assert.ok(fake.sent.slice(before).every(({ app }) => app === "cli_two"));
  assert.doesNotMatch(texts().join("\n"), /old reply/);

  // Feishu refuses a card with a picture that was not uploaded, and other cards it cannot show.
  const reply = (messageId, text) => {
    emit({ agentId: "a1", event: { type: "timeline", item: { type: "assistant_message", messageId, text } } });
    emit({ agentId: "a1", event: { type: "turn_completed" } });
  };
  reply("m3", "![Image](file:///tmp/a.png)\n\nSee ![chart](https://example.com/c.png) and `![x](y)`");
  await until(() => texts().includes("[图片]\n\nSee [chart](https://example.com/c.png) and `![x](y)`"));
  fake.send = () => {
    fake.send = null;
    throw Object.assign(new Error("400"), { response: { data: { code: 230099, msg: "card refused" } } });
  };
  reply("m4", "too many tables");
  await until(() => texts().includes("too many tables"));
  assert.deepEqual(JSON.parse(fake.sent.at(-1).content), { text: "too many tables" });

  seance.handleUnbind({});
  assert.doesNotMatch(output.join("\n"), new RegExp(SECRET));
});
