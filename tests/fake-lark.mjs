// A fake Feishu SDK behind the real server modules, which load it through `require`.
import { registerHooks } from "node:module";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The bundler accepts imports without an extension; Node does not.
registerHooks({
  resolve: (name, context, next) =>
    next(/^\.\.?\/[^.]*$/.test(name) && !context.parentURL?.includes("/node_modules/") ? `${name}.ts` : name, context),
});

export const SECRET = "secret-42";
export const OWNER = "ou_owner";
export const CHAT = "oc_private";

export const fake = {
  /** Options of every registerApp call; `scan` and `fail` settle the latest one. */
  registrations: [],
  sent: [],
  sockets: [],
  /** Replaces the answer to the next messages. */
  send: null,
};
export function reset() {
  Object.assign(fake, { registrations: [], sent: [], sockets: [], send: null });
}

globalThis.require = () => ({
  Domain: { Feishu: "feishu", Lark: "lark" },
  registerApp(options) {
    options.onQRCodeReady({ url: "https://example.com/scan", expireIn: 600 });
    return new Promise((resolve, reject) => {
      fake.registrations.push(options);
      fake.scan = (user_info = { open_id: OWNER, tenant_brand: "feishu" }, client_id = "cli_new") =>
        resolve({ client_id, client_secret: SECRET, user_info });
      fake.fail = (code) => reject({ code, description: code });
      options.signal.addEventListener("abort", () => reject({ code: "abort" }));
    });
  },
  Client: class {
    constructor(options) {
      this.options = options;
      this.im = {
        message: {
          create: async ({ params, data }) => {
            if (fake.send) return fake.send();
            fake.sent.push({ app: options.appId, domain: options.domain, to: [params.receive_id_type, data.receive_id], content: data.content });
            return { code: 0, data: { chat_id: CHAT, message_id: `om_${fake.sent.length}`, create_time: String(Date.now()) } };
          },
          list: async () => ({ data: { items: [] } }),
        },
      };
    }
  },
  EventDispatcher: class {
    register(handlers) {
      this.handlers = handlers;
      return this;
    }
  },
  WSClient: class {
    constructor(options) {
      this.options = options;
      this.open = false;
      fake.sockets.push(this);
    }
    async start({ eventDispatcher }) {
      this.open = true;
      this.receive = eventDispatcher.handlers["im.message.receive_v1"];
    }
    close() {
      this.open = false;
    }
  },
});

export const temporaryConfig = () => join(mkdtempSync(join(tmpdir(), "feishu-seance-test-")), "feishu-seance.config.json");

export async function until(condition) {
  for (let i = 0; i < 200; i++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("timed out");
}
