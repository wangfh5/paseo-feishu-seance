import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const bindingSchema = z.object({
  agentId: z.string(),
  workspaceId: z.string(),
  title: z.string().optional(),
  boundAt: z.string(),
});
export type SeanceBinding = z.output<typeof bindingSchema>;

export const seanceBind = defineRpc({
  name: "seance.bind",
  input: z.object({ agentId: z.string(), workspaceId: z.string(), title: z.string().optional() }),
  output: z.object({ ok: z.boolean(), configured: z.boolean() }),
});

export const seanceUnbind = defineRpc({
  name: "seance.unbind",
  input: z.object({ agentId: z.string().optional() }),
  output: z.object({ ok: z.boolean() }),
});

export const seanceStatus = defineRpc({
  name: "seance.status",
  input: z.object({}),
  output: z.object({
    configured: z.boolean(),
    configPath: z.string(),
    binding: bindingSchema.nullable(),
    forwardedTurns: z.number(),
  }),
});

/** 设置页显示的飞书连接状态。App Secret 不在其中，永远不发给客户端。 */
export const feishuStatus = defineRpc({
  name: "feishu.status",
  input: z.object({}),
  output: z.object({
    app: z.object({
      appId: z.string(),
      lark: z.boolean(),
      /** 扫码连接的；否则是手写的配置文件 */
      scanned: z.boolean(),
      /** 已知私聊的 ID，可以通灵 */
      ready: z.boolean(),
    }).nullable(),
    setup: z.object({
      existing: z.boolean(),
      code: z.object({ url: z.string(), qr: z.string(), expiresInSeconds: z.number() }).optional(),
    }).nullable(),
    error: z.string().optional(),
    configPath: z.string(),
    /** 正在通灵的会话 */
    seance: z.string().nullable(),
  }),
});

// 失败原因放在结果里返回：抛出的错误会被 Paseo 包上一层请求信息，没法直接给人看
const done = z.object({ error: z.string().optional() });
export const feishuConnect = defineRpc({ name: "feishu.connect", input: z.object({ existing: z.boolean() }), output: done });
export const feishuCancel = defineRpc({ name: "feishu.cancel", input: z.object({}), output: done });
export const feishuTest = defineRpc({ name: "feishu.test", input: z.object({}), output: done });
export const feishuDisconnect = defineRpc({ name: "feishu.disconnect", input: z.object({}), output: done });
