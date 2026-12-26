import { dispatchCommand } from "./commands";
import { controlGate, type Control, type Incoming } from "./control";
import { newSession } from "./new";
import { listSessions, switchSession } from "./sessions";
import { stopTurn } from "./stop";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type * as Lark from "@larksuiteoapi/node-sdk";
import { loadFeishuConfig, resolveConfigPath, type ReadyConfig } from "./config";
import { clientOptions, lark, markdownCard, plainError, silent, withoutImages } from "./lark";
import { createSetup } from "./setup";
import { feishuConnect, feishuStatus, seanceBind, seanceStatus, seanceUnbind, type SeanceBinding } from "../shared/seance";

type PaseoApi = PluginHandlerContext["paseo"];
// 从插件 SDK 的订阅回调推出事件类型，避免运行时安装 @getpaseo/client
type ListenerArg<F> = F extends (listener: (value: infer T) => void) => unknown ? T : never;
type PaseoAgentTimelineEvent = ListenerArg<ReturnType<PaseoApi["agents"]["ref"]>["timeline"]["subscribe"]>;
type PaseoAgentUpdate = ListenerArg<PaseoApi["agents"]["subscribe"]>;
type PaseoWorkspaceUpdate = ListenerArg<PaseoApi["workspaces"]["subscribe"]>;

// 配置默认放 ~/.paseo/feishu-seance.config.json（插件子进程 cwd 是 "/"，不能用相对路径），
// 旧名 feishu-relay.config.json 兜底兼容；也可用 FEISHU_SEANCE_CONFIG 指到别处。
// 没有配置时不能通灵，客户端会打开设置页引导连接（见 setup.ts）。
const dataDir = join(homedir(), ".paseo");
const legacyConfigPath = join(dataDir, "feishu-relay.config.json");
const configPath = resolveConfigPath(
  process.env.FEISHU_SEANCE_CONFIG, join(dataDir, "feishu-seance.config.json"), legacyConfigPath, existsSync,
);
const statePath = join(dirname(configPath), "feishu-seance.state.json");

let config: ReadyConfig | null = null;
let larkClient: Lark.Client | null = null;
let wsClient: Lark.WSClient | null = null;
let paseoApi: PaseoApi | null = null;
// announceId / announcedAt：本机降灵公告的 message_id 和发送时间（毫秒），用于判断是否已被别处的降灵取代。
// 升级前留下的绑定没有这两项，不参与让位判断。
type Binding = SeanceBinding & { announceId?: string; announcedAt?: string };
let binding: Binding | null = null;
let unsubscribeTimeline: (() => void) | null = null;
let unsubscribeDirectory: (() => void) | null = null;
let directoryWatchStarted = false;
let forwardedTurns = 0;

const ANNOUNCE_PREFIX = "🔮 已降灵：";
// 绑定的 agent 已不可用（删除、归档、provider 已卸载）时 daemon 报的错
const AGENT_GONE = /not found|archived|unknown agent|no such|unavailable provider/i;
const OWNERSHIP_CHECK_MS = 2 * 60 * 1000;
let ownershipTimer: ReturnType<typeof setInterval> | null = null;
// 让位检查的扫描起点（秒）：每次只扫上次检查之后的消息
let ownershipCheckedFrom: string | null = null;

// 处理过的飞书消息 id：没在 3 秒内确认的消息会被重投（比如图片下载慢），靠它避免转发两遍。
// 只留最近 1000 条，插件重启后清空。
const handledMessageIds = new Set<string>();

// 一个 turn 内 assistant_message 可能增量推送，按 messageId 聚合，turn 结束时一次性发出
let turnTexts = new Map<string, string>();
let turnToolCalls = 0;

function log(...args: unknown[]) {
  console.log("[feishu-seance]", ...args);
}

function readConfigFile(): unknown {
  return JSON.parse(readFileSync(configPath, "utf8"));
}

function loadState() {
  try {
    if (existsSync(statePath)) {
      const restored = JSON.parse(readFileSync(statePath, "utf8"));
      // 缺 workspaceId 的旧格式状态直接作废，让用户重绑一次
      binding = restored?.agentId && restored?.workspaceId ? restored : null;
      if (binding) log("restored binding:", binding);
    }
  } catch {
    binding = null;
  }
}

function saveState() {
  try {
    writeFileSync(statePath, JSON.stringify(binding));
  } catch (error) {
    console.error("[feishu-seance] failed to persist state:", error);
  }
}

async function sendToFeishu(text: string): Promise<void> {
  if (!larkClient || !config) return;
  const client = larkClient;
  const { chatId } = config;
  const send = (msg_type: string, content: string) =>
    client.im.message.create({ params: { receive_id_type: "chat_id" }, data: { receive_id: chatId, msg_type, content } });
  try {
    await send("interactive", markdownCard(text)).catch((error) => {
      // 没连上飞书时重发也没用；飞书拒收卡片（格式不支持、太长等）时改发纯文本，别让回复无声消失
      if (!error?.response) throw error;
      console.error("[feishu-seance] card refused, sending plain text:", plainError(error));
      return send("text", JSON.stringify({ text: withoutImages(text) }));
    });
  } catch (error) {
    console.error("[feishu-seance] feishu send failed:", plainError(error));
  }
}

// 降灵公告用纯文本消息发：其余消息都是卡片，而消息列表接口读不到 2.0 卡片的正文，
// 只有文本公告能被其他 daemon 可靠认出来。
async function announceSeance(title: string): Promise<{ id: string; at: string } | null> {
  const text = `${ANNOUNCE_PREFIX}${title}`;
  if (!larkClient || !config) return null;
  try {
    const res = await larkClient.im.message.create({
      params: { receive_id_type: "chat_id" },
      data: { receive_id: config.chatId, msg_type: "text", content: JSON.stringify({ text }) },
    });
    const id = res.data?.message_id;
    const at = res.data?.create_time;
    return id && at ? { id, at } : null;
  } catch (error) {
    console.error("[feishu-seance] feishu announce failed:", plainError(error));
    return null;
  }
}

// 多台 daemon 共用一个 bot 时，各自的本地绑定互相看不见，飞书又把入站消息随机投给其中一条长连接。
// 所以以群里最新的降灵公告为准：出现比本机更新的公告，本机就让位（归位并断开长连接）。
// 查询出错时不让位，宁可照旧转发，也不误断。
async function yieldIfSuperseded(note = ""): Promise<boolean> {
  const current = binding;
  if (!current?.announceId || !current.announcedAt || !larkClient || !config) return false;
  const from = ownershipCheckedFrom ?? String(Math.floor(Number(current.announcedAt) / 1000));
  let checkedUntil = from;
  let newerTitle: string | null = null;
  try {
    let pageToken: string | undefined;
    do {
      const res = await larkClient.im.message.list({
        params: {
          container_id_type: "chat",
          container_id: config.chatId,
          start_time: from,
          sort_type: "ByCreateTimeAsc",
          page_size: 50,
          page_token: pageToken,
        },
      });
      for (const m of res.data?.items ?? []) {
        if (m.create_time) checkedUntil = String(Math.floor(Number(m.create_time) / 1000));
        if (m.sender?.id !== config.appId || m.msg_type !== "text" || m.message_id === current.announceId) continue;
        // 同一毫秒的两条公告按 message_id 定先后，保证两台机器判断一致、只有一台让位
        const t = Number(m.create_time);
        const mine = Number(current.announcedAt);
        if (t < mine || (t === mine && (m.message_id ?? "") < current.announceId)) continue;
        const text: string = JSON.parse(m.body?.content ?? "{}").text ?? "";
        if (text.startsWith(ANNOUNCE_PREFIX)) newerTitle = text.slice(ANNOUNCE_PREFIX.length);
      }
      pageToken = res.data?.has_more ? res.data.page_token : undefined;
    } while (pageToken && newerTitle === null);
  } catch (error) {
    log("ownership check failed:", error instanceof Error ? error.message : String(error));
    return false;
  }
  if (binding !== current) return false;
  ownershipCheckedFrom = checkedUntil;
  if (newerTitle === null) return false;
  log("superseded by a newer séance, yielding:", newerTitle);
  releaseBinding(`${current.title ?? current.agentId} 已被新的降灵（${newerTitle}）取代${note}`);
  return true;
}

// 取出本轮已写的正文并清空缓存。每种结束方式都要取，否则正文会混进下一轮的卡片
function takeTurnText(): string {
  const text = [...turnTexts.values()].filter((t) => t.trim().length > 0).join("\n\n");
  const toolNote = text && turnToolCalls > 0 ? `\n——（本轮 ${turnToolCalls} 次工具调用）` : "";
  turnTexts = new Map();
  turnToolCalls = 0;
  return text + toolNote;
}

function onStreamEvent(stream: PaseoAgentTimelineEvent) {
  if (!binding || stream.agentId !== binding.agentId) return;
  const event = stream.event;
  switch (event.type) {
    case "timeline": {
      const item = event.item;
      if (item.type === "assistant_message") {
        // Paseo 在 turn_failed 之前补的报错副本，内容由下面的 ❌ 通知负责
        if (item.text.startsWith("[System Error]")) break;
        // 不同 provider 的增量推送语义不同：有的是 delta，有的是累计全文。
        // 启发式：新文本以旧文本为前缀则视为累计（覆盖），否则视为 delta（追加）。
        const key = item.messageId ?? "anon";
        const prev = turnTexts.get(key) ?? "";
        turnTexts.set(key, prev.length > 0 && item.text.startsWith(prev) ? item.text : prev + item.text);
      } else if (item.type === "tool_call" && (item.status === "completed" || item.status === "failed")) {
        turnToolCalls += 1;
      }
      break;
    }
    case "turn_completed": {
      const text = takeTurnText();
      if (text) {
        forwardedTurns += 1;
        void sendToFeishu(text);
      }
      break;
    }
    case "permission_requested":
      void sendToFeishu(`⚠️ 有待批准：${event.request.title ?? event.request.name}，请回桌面处理`);
      break;
    case "turn_failed": {
      const text = takeTurnText();
      // Paseo 有时把正常回复误报成错误，这时正文里已有同样的内容，不再重复
      const notice = text.includes(event.error.trim()) ? "❌ 本轮被标记为出错" : `❌ 本轮出错：${event.error}`;
      void sendToFeishu(text ? `${text}\n\n${notice}` : notice);
      break;
    }
    case "turn_canceled": {
      const text = takeTurnText();
      if (text) void sendToFeishu(`${text}\n\n⏹️ 本轮被打断，以上是打断前的内容`);
      break;
    }
  }
}

function boundAgentGone(update: PaseoAgentUpdate): boolean {
  if (!binding) return false;
  if (update.kind === "remove") return update.agentId === binding.agentId;
  return update.agent.id === binding.agentId && Boolean(update.agent.archivedAt);
}

function boundWorkspaceGone(update: PaseoWorkspaceUpdate): boolean {
  if (!binding) return false;
  if (update.kind === "remove") return update.id === binding.workspaceId;
  return update.workspace.id === binding.workspaceId && Boolean(update.workspace.archivingAt);
}

function releaseBinding(reason?: string): boolean {
  if (!binding) return false;
  unsubscribeTimeline?.();
  unsubscribeTimeline = null;
  // 没发完的正文不留给下一次通灵
  takeTurnText();
  binding = null;
  ownershipCheckedFrom = null;
  saveState();
  disconnectFeishuWs();
  void sendToFeishu(reason ? `🕊️ 已归位：${reason}` : "🕊️ 已归位");
  return true;
}

function subscribeBoundAgent() {
  unsubscribeTimeline?.();
  unsubscribeTimeline = null;
  if (!binding || !paseoApi) return;
  unsubscribeTimeline = paseoApi.agents.ref(binding.agentId).timeline.subscribe(onStreamEvent);
  log("subscribed timeline for agent", binding.agentId);
}

// agent_update / workspace_update 默认不推到会话，要先 list({ subscribe }) 打开目录流。
function ensureSession(paseo: PaseoApi) {
  paseoApi = paseo;
  if (!unsubscribeDirectory) {
    const unsubAgents = paseo.agents.subscribe((update: PaseoAgentUpdate) => {
      // 新会话的标题由 Paseo 在第一条消息后生成，用户也可能改名
      if (update.kind === "upsert" && update.agent.id === binding?.agentId && update.agent.title
          && update.agent.title !== binding.title) {
        binding.title = update.agent.title;
        saveState();
      }
      if (!boundAgentGone(update)) return;
      log("bound agent archived/removed, unbinding");
      releaseBinding("会话已关闭");
    });
    const unsubWorkspaces = paseo.workspaces.subscribe((update: PaseoWorkspaceUpdate) => {
      if (!boundWorkspaceGone(update)) return;
      log("bound workspace archiving/removed, unbinding");
      releaseBinding("会话已关闭");
    });
    unsubscribeDirectory = () => {
      unsubAgents();
      unsubWorkspaces();
    };
  }
  if (directoryWatchStarted) return;
  directoryWatchStarted = true;
  void Promise.all([
    paseo.agents.list({ subscribe: {}, scope: "active" }),
    paseo.workspaces.list({ subscribe: {} }),
  ])
    .then(() => {
      log("subscribed agent/workspace directories");
    })
    .catch((error) => {
      directoryWatchStarted = false;
      console.error("[feishu-seance] failed to subscribe directories:", error);
    });
}

async function dropBindingIfGone() {
  const current = binding;
  if (!current || !paseoApi) return;
  try {
    const result = await paseoApi.agents.ref(current.agentId).refresh();
    if (binding?.agentId !== current.agentId) return;
    if (!result?.agent || result.agent.archivedAt) {
      log("bound agent missing or archived on refresh, unbinding");
      releaseBinding("会话已关闭");
    }
  } catch (error) {
    if (binding?.agentId !== current.agentId) return;
    const message = error instanceof Error ? error.message : String(error);
    if (AGENT_GONE.test(message)) {
      log("bound agent refresh said gone, unbinding:", message);
      releaseBinding("会话已关闭");
    } else {
      log("bound agent refresh failed:", message);
    }
  }
}

// 下载飞书消息里的图片，连同文本一起发给绑定的 agent
async function forwardToAgent(text: string, imageKeys: string[], messageId: string) {
  const current = binding;
  if (!current || !paseoApi || !larkClient) return;
  let sending = false;
  try {
    const images: Array<{ data: string; mimeType: string }> = [];
    for (const imageKey of imageKeys) {
      const res = await larkClient.im.messageResource.get({
        path: { message_id: messageId, file_key: imageKey },
        params: { type: "image" },
      }).catch((error) => {
        throw new Error(`从飞书下载图片失败：${plainError(error)}`);
      });
      const tmp = join(tmpdir(), `feishu-seance-${messageId}-${imageKey}`);
      await res.writeFile(tmp);
      const buf = readFileSync(tmp);
      unlinkSync(tmp);
      const mimeType = buf[0] === 0xff && buf[1] === 0xd8 ? "image/jpeg" : "image/png";
      images.push({ data: buf.toString("base64"), mimeType });
    }
    const prompt = text || "（飞书发来图片）";
    // 下载图片期间可能已归位或改绑，别把消息发给已经不在通灵的会话
    if (binding !== current) {
      await sendToFeishu("通灵已变更，这条消息没送达，请重发");
      return;
    }
    sending = true;
    await paseoApi.agents
      .ref(current.agentId)
      .send(prompt, images.length > 0 ? { images } : undefined);
    await sendToFeishu(`✅ 已送达 ${current.title ?? current.agentId}${images.length > 0 ? `（含 ${images.length} 张图片）` : ""}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // 绑定的会话已经用不了了，留着绑定只会让之后每条消息都失败；
    // 但送达期间若已改绑，失败的是旧会话，不能连累新绑定
    if (sending && AGENT_GONE.test(message) && binding === current) {
      log("bound agent unusable on send, unbinding:", message);
      releaseBinding(`会话已失效，消息未送达（${message}）`);
      return;
    }
    await sendToFeishu(`❌ 送达失败：${message}`);
  }
}

// post（富文本）消息：段落 → 段内节点；抽出纯文本和内嵌图片 key。
// 引用别人的消息、图文混排都会被飞书转成 post，不走 text 类型。
function parsePostContent(content: string): { text: string; imageKeys: string[] } {
  const parsed = JSON.parse(content) as {
    title?: string;
    content?: Array<Array<{ tag: string; text?: string; image_key?: string }>>;
  };
  const texts: string[] = [];
  const imageKeys: string[] = [];
  if (parsed.title?.trim()) texts.push(parsed.title.trim());
  for (const para of parsed.content ?? []) {
    let line = "";
    for (const seg of para) {
      if (seg.tag === "text" || seg.tag === "a") line += seg.text ?? "";
      else if (seg.tag === "img" && seg.image_key) imageKeys.push(seg.image_key);
    }
    if (line.trim()) texts.push(line);
  }
  return { text: texts.join("\n").trim(), imageKeys };
}

const runControl = controlGate();

// 按到达顺序逐条处理：紧跟在 /switch 后面的消息要等切换完成，否则会发给旧会话。
// 最多等 10 秒，免得一张下载卡住的图片把后面的 /stop 也堵住
let inbound: Promise<void> = Promise.resolve();
function queueFeishuMessage(data: Parameters<typeof onFeishuMessage>[0]): Promise<void> {
  const handled = inbound.then(() => onFeishuMessage(data));
  inbound = Promise.race([handled, sleep(10_000)]);
  return handled;
}

async function onFeishuMessage(data: {
  sender?: { sender_id?: { open_id?: string } };
  message?: Incoming;
}) {
  log("inbound event:", JSON.stringify(data.message ?? {}).slice(0, 300));
  try {
    const message = data.message;
    const chatId = message?.chat_id;
    const source = config;
    if (!message || !chatId || !config) return;
    const target = config.chatId;
    const original = binding;
    const allowed = config.allowedChatIds ?? [config.chatId];
    if (!allowed.includes(chatId)) {
      log("rejected message from non-whitelisted chat:", chatId);
      return;
    }
    if (config.ownerOpenId && data.sender?.sender_id?.open_id !== config.ownerOpenId) {
      log("rejected message from someone other than the owner");
      return;
    }
    // 本机若已被别处的降灵取代，这条消息是飞书误投过来的。SDK 要等本函数返回才回确认，
    // 而让位会先断开长连接，确认发不出去，飞书约 15 秒后就会把消息（含图片）重投给仍在线的连接。
    // 所以别改成先确认再断开，也别让用户立刻重发，否则新会话会收到两遍。
    if (await yieldIfSuperseded("；刚才这条消息飞书会自动转投，通常约 20 秒，没看到「✅ 已送达」或命令回复再重发")) return;
    // 检查期间断开或换了应用
    if (config !== source) return;
    const msgType = data.message?.message_type;
    const messageId = data.message?.message_id ?? "";
    // 放在让位检查之后：让位的消息没有处理，若很快又在本机降灵，重投过来时还要照常转发
    if (messageId) {
      if (handledMessageIds.has(messageId)) {
        log("duplicate delivery ignored:", messageId);
        return;
      }
      handledMessageIds.add(messageId);
      if (handledMessageIds.size > 1000) handledMessageIds.delete(handledMessageIds.values().next().value!);
    }
    const content = data.message?.content ?? "{}";
    let text = "";
    let imageKeys: string[] = [];
    try {
      if (msgType === "text") {
        text = JSON.parse(content).text?.trim() ?? "";
      } else if (msgType === "image") {
        imageKeys = [JSON.parse(content).image_key].filter(Boolean);
      } else if (msgType === "post") {
        ({ text, imageKeys } = parsePostContent(content));
      } else {
        log("unsupported message_type:", msgType);
        await sendToFeishu(`暂不支持的消息类型：${msgType}（目前支持文字、图片、图文混排）`);
        return;
      }
    } catch {
      log("failed to parse message content:", content.slice(0, 200));
      return;
    }
    const control = (run: (context: Control) => Promise<string>) =>
      runControl(message, target, paseoApi, original, () => original === binding, run);
    const reply = await dispatchCommand(text, {
      stop: { usage: "/stop 停止当前任务，保留通灵", run: () => control((ctx) => stopTurn(ctx)) },
      status: {
        usage: "/status 查看当前通灵会话",
        run: () => binding ? `🔮 通灵中：${binding.title ?? binding.agentId}` : "尚未降灵。去桌面端 ⌘K 执行「通灵到飞书」",
      },
      sessions: {
        usage: "/sessions 列出当前工作区的会话，/sessions all 包括子 agent",
        takesArgument: true,
        run: (argument) => control((ctx) => listSessions(ctx, argument)),
      },
      switch: {
        usage: "/switch 会话ID 切换到该会话，只需输入前几位",
        takesArgument: true,
        run: (id) => control((ctx) => switchSession(ctx, id, switchTo)),
      },
      new: {
        usage: "/new [标题] 新建会话并切换过去，沿用当前的模型和权限",
        takesArgument: true,
        run: (title) => control((ctx) => newSession(ctx, title, switchTo)),
      },
    }, imageKeys.length > 0);
    if (reply !== undefined) {
      await sendToFeishu(reply);
      return;
    }
    if (!text && imageKeys.length === 0) {
      log("empty message after parse, ignored");
      return;
    }
    if (!binding || !paseoApi) {
      await sendToFeishu("尚未降灵，消息未送达");
      return;
    }
    await forwardToAgent(text, imageKeys, messageId);
  } catch (error) {
    console.error("[feishu-seance] inbound handler crashed:", error);
  }
}

// REST 客户端只发消息、不收事件，一直挂着无害
function ensureLarkClient() {
  if (larkClient || !config) return;
  larkClient = new (lark().Client)(clientOptions(config));
}

// 飞书长连接是集群模式：同一 app 有多条连接时，事件随机投递给其中一条，不广播。
// 因此只在降灵期间持有连接——未降灵的 daemon 若常挂连接，会把本应发给
// 已降灵 daemon 的消息吞掉（两台机器共用同一 bot 时必然踩中）。
function connectFeishuWs() {
  if (wsClient || !config) return;
  const dispatcher = new (lark().EventDispatcher)({ logger: silent }).register({
    "im.message.receive_v1": queueFeishuMessage,
  });
  wsClient = new (lark().WSClient)({
    ...clientOptions(config),
    onError: (error) => console.error("[feishu-seance] feishu websocket failed:", plainError(error)),
  });
  void wsClient.start({ eventDispatcher: dispatcher });
  log("feishu websocket client started");
  // 定时自检：被取代后尽快断开，别等误投的消息来了才发现
  ownershipTimer = setInterval(() => void yieldIfSuperseded(), OWNERSHIP_CHECK_MS);
}

function disconnectFeishuWs() {
  if (ownershipTimer) clearInterval(ownershipTimer);
  ownershipTimer = null;
  if (!wsClient) return;
  // close() 是 1.73+ 才有的公开方法；防御一下旧版 SDK
  const closable = wsClient as unknown as { close?: (params?: { force?: boolean }) => void };
  try {
    closable.close?.();
    log("feishu websocket client closed");
  } catch (error) {
    console.error("[feishu-seance] feishu ws close failed:", error);
  }
  wsClient = null;
}

// 模块加载时初始化一次（插件子进程随 contribute 一起求值）。
// 有持久化绑定（daemon/插件重启恢复）时立即重连长连接。
const saved = loadFeishuConfig(configPath, readConfigFile);
if (saved?.chatId) config = saved as ReadyConfig;
ensureLarkClient();
loadState();
if (binding && !config) {
  binding = null;
  saveState();
}
if (binding) connectFeishuWs();
if (!config) log("Feishu is not connected yet; expected a config at", configPath);

const setup = createSetup({ path: configPath, saved, use: useConfig });

// 连接或断开。正在进行的通灵先用旧应用归位，再换。
function useConfig(next: ReadyConfig | null) {
  releaseBinding("飞书已断开");
  config = next;
  larkClient = null;
  ensureLarkClient();
}

export function handleFeishuStatus(): RpcOutput<typeof feishuStatus> {
  return { ...setup.status(), configPath, seance: binding && (binding.title ?? binding.agentId) };
}

async function attempt(action: () => void | Promise<void>): Promise<{ error?: string }> {
  try {
    await action();
    return {};
  } catch (error) {
    return { error: plainError(error) };
  }
}

export const handleFeishuConnect = ({ existing }: RpcInput<typeof feishuConnect>) => attempt(() => setup.start(existing));
export const handleFeishuCancel = () => attempt(setup.cancel);
export const handleFeishuTest = () => attempt(setup.test);
export const handleFeishuDisconnect = () => attempt(setup.disconnect);

export function handleBind(
  input: RpcInput<typeof seanceBind>,
  { paseo }: PluginHandlerContext,
): RpcOutput<typeof seanceBind> {
  ensureSession(paseo);
  if (!config) return { ok: false, configured: false };
  activateBinding(input);
  return { ok: true, configured: true };
}

// Leave the current subscription in place until the new agent is ready and still eligible.
async function switchTo(ctx: Control, agentId: string): Promise<boolean> {
  const handle = ctx.api.agents.ref(agentId);
  const subscription = handle.timeline.subscribe(onStreamEvent);
  let adopted = false;
  try {
    await subscription.ready;
    const agent = (await handle.refresh())?.agent;
    if (!ctx.current() || !agent || agent.id !== agentId || agent.workspaceId !== ctx.binding.workspaceId ||
        agent.archivedAt || agent.providerUnavailable) {
      return false;
    }
    activateBinding({ agentId, workspaceId: ctx.binding.workspaceId, title: agent.title ?? "新会话" }, subscription);
    adopted = true;
    return true;
  } finally {
    if (!adopted) subscription();
  }
}

function activateBinding(input: RpcInput<typeof seanceBind>, subscription?: () => void) {
  const next: Binding = {
    agentId: input.agentId,
    workspaceId: input.workspaceId,
    title: input.title,
    boundAt: new Date().toISOString(),
  };
  // 换了会话：旧会话写到一半的正文先单独发出，免得混进新会话的卡片
  if (binding && binding.agentId !== next.agentId) {
    const text = takeTurnText();
    if (text) void sendToFeishu(`${text}\n\n🔀 已离开「${binding.title ?? binding.agentId}」，它的后续内容不再发到这里`);
  }
  binding = next;
  ownershipCheckedFrom = null;
  saveState();
  if (subscription) {
    unsubscribeTimeline?.();
    unsubscribeTimeline = subscription;
  } else {
    subscribeBoundAgent();
  }
  connectFeishuWs();
  void announceSeance(input.title ?? input.agentId).then((sent) => {
    if (!sent || binding !== next) return;
    next.announceId = sent.id;
    next.announcedAt = sent.at;
    saveState();
  });
}

export function handleUnbind(input: RpcInput<typeof seanceUnbind>): RpcOutput<typeof seanceUnbind> {
  // 桌面端每 5 秒才同步一次，它要归位的可能是已经切走的旧会话
  if (!input.agentId || input.agentId === binding?.agentId) releaseBinding();
  return { ok: true };
}

export function handleStatus(
  _input: RpcInput<typeof seanceStatus>,
  { paseo }: PluginHandlerContext,
): RpcOutput<typeof seanceStatus> {
  // status 查询也顺手复活 paseo 引用与订阅（daemon 重启后第一次 RPC 时恢复）
  const first = !paseoApi;
  ensureSession(paseo);
  if (first) {
    subscribeBoundAgent();
    void dropBindingIfGone();
  }
  // 长连接只随降灵持有；绑定仍在而连接缺失（如启动时建连失败）时补连
  if (binding) connectFeishuWs();
  return {
    configured: config !== null,
    configPath,
    binding,
    forwardedTurns,
  };
}

export function shutdownSeance() {
  setup.cancel();
  unsubscribeTimeline?.();
  unsubscribeTimeline = null;
  unsubscribeDirectory?.();
  unsubscribeDirectory = null;
  disconnectFeishuWs();
  // lark 的定时器和订阅可能仍吊住事件循环，导致子进程退不出、
  // daemon 卡在 "Stopping plugin"。cleanup 里兜底直接退。
  larkClient = null;
  setTimeout(() => process.exit(0), 200);
}
