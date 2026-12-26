import { accessSync, constants, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { RpcOutput } from "@getpaseo/plugin";
import qrcode from "qrcode";
import type { feishuStatus } from "../shared/seance";
import type { Config, ReadyConfig } from "./config";
import { clientOptions, lark, markdownCard, plainError } from "./lark";

// 扫码连接飞书，以及设置页上的其他操作。凭据写进和手写配置同一个文件，用 ownerOpenId 区分：
// 没有这一项的就是手写的，插件只读，不覆盖也不删除。

// 单聊里用到的全部权限，每个接口取官方文档列出的可选权限中最窄的一个。
// 更窄的 im:message.history:readonly 不能用：扫码的确认页会悄悄丢掉它。
const SCOPES = [
  "im:message:send_as_bot", // 发消息
  "im:message.p2p_msg:readonly", // 接收用户发给机器人的单聊消息
  "im:message:readonly", // 读单聊历史（让位检查）和下载消息里的图片
];

const WELCOME = "✅ 飞书已连接，只有你能通过这个机器人操作 agent。\n在 Paseo 里打开一个会话，按 ⌘K 选「通灵到飞书」即可开始。机器人只在通灵期间在线。";

interface Setup {
  abort: AbortController;
  /** 选用已有的应用，而不是新建 */
  existing: boolean;
  /** 飞书给出二维码之后、扫码完成之前才有 */
  code?: { url: string; qr: string; expiresAt: number };
}

type Status = Pick<RpcOutput<typeof feishuStatus>, "app" | "setup" | "error">;

export function createSetup({ path, saved, use }: {
  path: string;
  /** 启动时读到的配置 */
  saved: Config | null;
  /** 让通灵改用这份配置；null 表示断开 */
  use: (config: ReadyConfig | null) => void;
}) {
  let setup: Setup | null = null;
  let error: string | undefined;

  function status(): Status {
    const code = setup?.code;
    return {
      app: saved && { appId: saved.appId, lark: saved.brand === "lark", scanned: Boolean(saved.ownerOpenId), ready: Boolean(saved.chatId) },
      setup: setup && {
        existing: setup.existing,
        code: code && { url: code.url, qr: code.qr, expiresInSeconds: Math.max(0, Math.round((code.expiresAt - Date.now()) / 1000)) },
      },
      error,
    };
  }

  function write(config: Config) {
    const temporary = `${path}.tmp`;
    try {
      writeFileSync(temporary, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
      renameSync(temporary, path);
    } catch (e) {
      rmSync(temporary, { force: true });
      throw e;
    }
  }

  function refuseExistingFile() {
    if (existsSync(path)) throw new Error(`${path} 已经存在，插件不会覆盖它。要用这份配置，请重载插件；要改用扫码，请先移走它。`);
  }

  /** 磁盘上的文件仍是扫码写入的那一份才能改或删；被手动删掉时返回 null。 */
  function ownFile(config: Config): Config | null {
    if (!existsSync(path)) return null;
    let file: Config | null = null;
    try {
      file = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      // 读不懂的文件也不是我们写的那份
    }
    if (file?.appId !== config.appId || file.ownerOpenId !== config.ownerOpenId) {
      throw new Error(`${path} 在连接之后被改过，插件不会动它。请检查这个文件，然后重载插件。`);
    }
    return file;
  }

  /** 发给扫码的人；手写配置发到它的 chatId。飞书的回复里有私聊的 chat_id，第一次发送后记下来。 */
  async function message(text: string) {
    const config = saved;
    if (!config) throw new Error("还没有连接飞书。");
    const res = await new (lark().Client)(clientOptions(config)).im.message.create({
      params: { receive_id_type: config.ownerOpenId ? "open_id" : "chat_id" },
      data: { receive_id: config.ownerOpenId ?? config.chatId!, msg_type: "interactive", content: markdownCard(text) },
    });
    if (res.code) throw new Error(`${res.msg} (${res.code})`);
    // 发送期间可能已经断开
    if (saved !== config || !config.ownerOpenId || config.chatId) return;
    const chatId = res.data?.chat_id;
    if (!chatId) throw new Error("飞书没有返回私聊的 ID");
    const ready = { ...config, chatId };
    write({ ...ownFile(config), ...ready });
    saved = ready;
    use(ready);
  }

  async function connect(current: Setup) {
    const { existing, abort: { signal } } = current;
    const app = await lark().registerApp({
      signal,
      // 不加这一项，飞书的页面就会让用户选已有的应用
      createOnly: !existing,
      ...(existing ? {} : { appPreset: { name: "Paseo 通灵", desc: "在飞书里继续和 Paseo 的 agent 对话" } }),
      // preset: false 去掉平台默认模板里的权限，只申请下面这些
      addons: { preset: false, scopes: { tenant: SCOPES }, events: { items: { tenant: ["im.message.receive_v1"] } } },
      onQRCodeReady: ({ url, expireIn }) => {
        const expiresAt = Date.now() + expireIn * 1000;
        qrcode.toDataURL(url, { errorCorrectionLevel: "L", scale: 6 }).then(
          (qr) => (current.code = { url, qr, expiresAt }),
          (e) => console.error("[feishu-seance] QR code not drawn:", String(e)),
        );
      },
    });
    if (signal.aborted) return;
    current.code = undefined;
    // 已有的应用可能别处在用，绝不建议删除
    const retry = existing ? "请重试。" : `请在飞书开发者后台删除刚建的应用 ${app.client_id}，然后重试。`;
    const ownerOpenId = app.user_info?.open_id;
    if (!ownerOpenId) throw new Error(`飞书没有说明是谁扫的码，无法确定谁能使用机器人，所以什么都没保存。${retry}`);
    const config: Config = {
      appId: app.client_id,
      appSecret: app.client_secret,
      ownerOpenId,
      ...(app.user_info?.tenant_brand === "lark" ? { brand: "lark" as const } : {}),
    };
    try {
      refuseExistingFile();
      write(config);
    } catch (e) {
      throw new Error(`凭据没有保存成功：${plainError(e)} ${retry}`);
    }
    saved = config;
    await message(WELCOME).catch((e) => {
      throw new Error(`凭据已保存，但给你的第一条消息没发出去：${plainError(e)}。请点「发送测试消息」重试，成功后才能通灵。`);
    });
  }

  return {
    status,

    /** 立即返回，进度通过 status 查看。 */
    start(existing: boolean) {
      // 可能已在另一个窗口开始，那边的二维码这里也能看到
      if (setup) return;
      if (saved) throw new Error("已经连接了飞书应用，要换请先断开。");
      // 建应用之前先确认凭据存得下来，免得留下没人用的应用
      refuseExistingFile();
      try {
        mkdirSync(dirname(path), { recursive: true });
        accessSync(dirname(path), constants.W_OK);
      } catch (e) {
        throw new Error(`没法在 ${dirname(path)} 保存凭据：${plainError(e)}`);
      }
      error = undefined;
      const current: Setup = { abort: new AbortController(), existing };
      setup = current;
      void connect(current)
        .catch((e) => {
          if (current.abort.signal.aborted) return;
          const code = (e as { code?: string } | null)?.code;
          error = code === "expired_token" ? "二维码已过期，请重新获取。"
            : code === "access_denied" ? "你在飞书里取消了授权，没有连接。"
            : plainError(e);
          console.error("[feishu-seance] Feishu setup failed:", plainError(e));
        })
        .finally(() => {
          if (setup === current) setup = null;
        });
    },

    cancel() {
      setup?.abort.abort();
      setup = null;
    },

    async test() {
      await message("这是一条来自 Paseo 的测试消息。").catch((e) => {
        throw new Error(`测试消息没发出去：${plainError(e)}`);
      });
      error = undefined;
    },

    disconnect() {
      if (!saved) return;
      if (!saved.ownerOpenId) throw new Error(`这份配置是手写的，插件不会删除它。请移走 ${path}，然后重载插件。`);
      if (ownFile(saved)) rmSync(path);
      saved = null;
      error = undefined;
      use(null);
    },
  };
}
