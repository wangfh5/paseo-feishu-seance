import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { CHAT, OWNER, SECRET, fake, reset, temporaryConfig, until } from "./fake-lark.mjs";

const { createSetup } = await import("../server/setup.ts");
const { loadFeishuConfig } = await import("../server/config.ts");

const output = [];
const { error: consoleError } = console;
beforeEach(() => {
  reset();
  output.length = 0;
  console.error = (...args) => output.push(args.map(String).join(" "));
});
afterEach(() => {
  console.error = consoleError;
  assert.doesNotMatch(output.join("\n"), new RegExp(SECRET));
});

function make(saved = null, path = temporaryConfig()) {
  const used = [];
  const setup = createSetup({ path, saved, use: (config) => used.push(config) });
  const file = () => JSON.parse(readFileSync(path, "utf8"));
  const idle = () => until(() => !setup.status().setup);
  return { setup, path, used, file, idle };
}

test("a new app: the code shows, credentials are saved, and the first message gives the chat", async () => {
  const { setup, path, used, file, idle } = make();
  setup.start(false);
  setup.start(false); // a second window joins the same setup
  await until(() => setup.status().setup.code);
  assert.equal(fake.registrations.length, 1);
  const { url, qr, expiresInSeconds } = setup.status().setup.code;
  assert.equal(url, "https://example.com/scan");
  assert.match(qr, /^data:image\/png;base64,/);
  assert.ok(expiresInSeconds > 590 && expiresInSeconds <= 600);

  const [options] = fake.registrations;
  assert.equal(options.createOnly, true);
  assert.deepEqual(options.addons, {
    preset: false,
    scopes: { tenant: ["im:message:send_as_bot", "im:message.p2p_msg:readonly", "im:message.history:readonly"] },
    events: { items: { tenant: ["im.message.receive_v1"] } },
  });

  fake.scan();
  await idle();
  const config = { appId: "cli_new", appSecret: SECRET, ownerOpenId: OWNER, chatId: CHAT };
  assert.deepEqual(file(), config);
  assert.deepEqual(used, [config]);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(dirname(path)), ["feishu-seance.config.json"]);
  assert.deepEqual(fake.sent.map((m) => m.to), [["open_id", OWNER]]);
  assert.deepEqual(setup.status(), { app: { appId: "cli_new", lark: false, scanned: true, ready: true }, setup: null, error: undefined });
  assert.doesNotMatch(JSON.stringify(setup.status()), new RegExp(SECRET));
  // The next start reads it like any other config.
  assert.deepEqual(loadFeishuConfig(path, file), config);
});

test("an existing app: Feishu lets the user choose, and Lark accounts use Lark", async () => {
  const { setup, file, idle } = make();
  setup.start(true);
  assert.equal(fake.registrations[0].createOnly, false);
  assert.equal(fake.registrations[0].appPreset, undefined);
  fake.scan({ open_id: OWNER, tenant_brand: "lark" }, "cli_old");
  await idle();
  assert.equal(file().appId, "cli_old");
  assert.equal(file().brand, "lark");
  assert.equal(fake.sent[0].domain, "lark");
});

test("cancel saves nothing, shows no error, and allows another try", async () => {
  const { setup, path } = make();
  setup.start(false);
  setup.cancel();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(setup.status(), { app: null, setup: null, error: undefined });
  assert.equal(existsSync(path), false);
  setup.start(false);
  assert.equal(fake.registrations.length, 2);
  setup.cancel();
});

test("expiry, refusal and a missing user are explained and save nothing", async () => {
  for (const [settle, expected] of [
    [() => fake.fail("expired_token"), /已过期/],
    [() => fake.fail("access_denied"), /取消了授权/],
    [() => fake.scan({}), /没有说明是谁扫的码.*cli_new/],
  ]) {
    const { setup, path, used, idle } = make();
    setup.start(false);
    settle();
    await idle();
    assert.match(setup.status().error, expected);
    assert.equal(existsSync(path), false);
    assert.equal(used.length, 0);
  }
  const { setup, idle } = make();
  setup.start(true);
  fake.scan({});
  await idle();
  assert.doesNotMatch(setup.status().error, /删除/); // it may be in use elsewhere
});

test("a folder that cannot be written stops the setup before an app is created", () => {
  const blocked = temporaryConfig();
  writeFileSync(blocked, "a file, not a folder");
  const { setup } = make(null, `${blocked}/feishu-seance.config.json`);
  assert.throws(() => setup.start(false), /没法在/);
  assert.equal(fake.registrations.length, 0);
});

test("a save that fails after the scan says what to do and leaves nothing behind", async () => {
  const { setup, path, used, idle } = make();
  setup.start(false);
  mkdirSync(`${path}.tmp`); // the temporary file cannot be written
  fake.scan();
  await idle();
  assert.match(setup.status().error, /没有保存成功.*cli_new/);
  assert.equal(setup.status().app, null);
  assert.equal(existsSync(path), false);
  assert.equal(used.length, 0);
});

test("a failed first message keeps the credentials; the test message finishes the setup", async () => {
  const { setup, used, file, idle } = make();
  fake.send = () => {
    throw Object.assign(new Error("Request failed"), {
      config: { data: SECRET },
      response: { data: { code: 230013, msg: "Bot has NO availability to this user." } },
    });
  };
  setup.start(false);
  fake.scan();
  await idle();
  assert.match(setup.status().error, /第一条消息没发出去：Bot has NO availability.*230013.*发送测试消息/);
  assert.equal(setup.status().app.ready, false);
  assert.equal(used.length, 0);
  // A restart in this state still loads the file.
  assert.equal(loadFeishuConfig("x", file).chatId, undefined);
  await assert.rejects(setup.test(), /测试消息没发出去/);
  fake.send = null;
  await setup.test();
  assert.equal(file().chatId, CHAT);
  assert.equal(used[0].chatId, CHAT);
  assert.deepEqual([setup.status().app.ready, setup.status().error], [true, undefined]);
});

test("disconnect removes only the file the scan wrote", async () => {
  const { setup, path, used, file, idle } = make();
  setup.start(false);
  fake.scan();
  await idle();
  const scanned = file();
  writeFileSync(path, JSON.stringify({ appId: "cli_mine", appSecret: SECRET, chatId: "oc_mine" }));
  assert.throws(() => setup.disconnect(), /被改过/);
  assert.equal(file().appId, "cli_mine");
  assert.ok(setup.status().app);
  writeFileSync(path, JSON.stringify(scanned));
  setup.disconnect();
  assert.equal(existsSync(path), false);
  assert.equal(used.at(-1), null);
  assert.equal(setup.status().app, null);
});

test("a hand-written config is used as it is, never overwritten or deleted", async () => {
  const mine = { appId: "cli_mine", appSecret: SECRET, chatId: "oc_mine", allowedChatIds: ["oc_mine"] };
  const { setup, path, used, file } = make(mine);
  writeFileSync(path, JSON.stringify(mine));
  assert.deepEqual(setup.status().app, { appId: "cli_mine", lark: false, scanned: false, ready: true });
  assert.throws(() => setup.start(false), /先断开/);
  assert.throws(() => setup.disconnect(), /手写的/);
  await setup.test();
  assert.deepEqual(fake.sent[0].to, ["chat_id", "oc_mine"]);
  assert.deepEqual(file(), mine);
  assert.equal(used.length, 0);
});

test("a config that appears after the plugin started is not overwritten", async () => {
  const { setup, path, idle } = make();
  setup.start(true);
  writeFileSync(path, "{}");
  fake.scan();
  await idle();
  assert.match(setup.status().error, /已经存在/);
  assert.equal(readFileSync(path, "utf8"), "{}");
  assert.throws(() => setup.start(false), /已经存在/);
});
