import { type PluginSurfaceProps, useRpc } from "@getpaseo/plugin/client";
import { ExternalLink, SettingsAction, SettingsCard, SettingsRow, SettingsSection } from "@getpaseo/plugin/client/ui";
import type { RpcOutput } from "@getpaseo/plugin";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { Image, Text, View } from "react-native";
import { feishuCancel, feishuConnect, feishuDisconnect, feishuStatus, feishuTest } from "../shared/seance";

type Status = RpcOutput<typeof feishuStatus>;
type Colors = PluginSurfaceProps["theme"]["colors"];

interface StepProps {
  colors: Colors;
  busy: boolean;
  /** 执行操作、显示它的错误，再刷新状态；done 是成功后的提示 */
  run: (action: () => Promise<{ error?: string }>, done?: string) => () => void;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

function Note({ children, color }: { children: ReactNode; color: string }) {
  return <Text style={{ color, fontSize: 13, lineHeight: 19, paddingHorizontal: 16, paddingVertical: 8 }}>{children}</Text>;
}

/** 设置 › 插件 › 飞书通灵：连接飞书应用，或管理已有的连接。 */
export function FeishuScreen({ theme: { colors } }: PluginSurfaceProps) {
  const load = useRpc(feishuStatus);
  const query = useQuery({ queryKey: ["feishu-seance.feishu"], queryFn: () => load({}), refetchInterval: 2000 });
  const [result, setResult] = useState<{ text: string; failed: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const run: StepProps["run"] = (action, done) => async () => {
    setResult(null);
    setBusy(true);
    try {
      const { error } = await action();
      if (error) setResult({ text: error, failed: true });
      else if (done) setResult({ text: done, failed: false });
    } catch (error) {
      setResult({ text: message(error), failed: true });
    }
    await query.refetch();
    setBusy(false);
  };
  const status = query.data;
  if (!status) return <Note color={query.isError ? colors.statusDanger : colors.foregroundMuted}>{query.isError ? message(query.error) : "加载中…"}</Note>;
  const props = { colors, busy, run };
  const error = result?.failed ? result.text : status.error;
  return (
    <SettingsSection title="飞书">
      <SettingsCard>
        {status.app ? <Connected {...props} app={status.app} status={status} /> : status.setup ? <Scan {...props} setup={status.setup} /> : <Connect {...props} />}
        {error ? <Note color={colors.statusDanger}>{error}</Note> : null}
        {result && !result.failed ? <Note color={colors.foregroundMuted}>{result.text}</Note> : null}
      </SettingsCard>
    </SettingsSection>
  );
}

function Connect({ colors, busy, run }: StepProps) {
  const connect = useRpc(feishuConnect);
  return (
    <>
      <SettingsRow label="还没有连接飞书" hint="连接之后才能通灵：回到要带走的会话，按 ⌘K 选「通灵到飞书」。" />
      <SettingsAction
        label="新建飞书应用"
        hint="用手机飞书扫码确认，应用会自动建好。谁扫码，就只有谁能通过机器人操作 agent。"
        actionLabel="获取二维码"
        disabled={busy}
        onPress={run(() => connect({ existing: false }))}
      />
      <SettingsAction
        label="使用已有的应用"
        hint="别的电脑已经连过，或之前断开过？用同一个飞书账号扫码，选同一个应用。几台电脑可以共用，后开始的通灵会接管。"
        actionLabel="选择应用"
        disabled={busy}
        onPress={run(() => connect({ existing: true }))}
      />
      <Note color={colors.foregroundMuted}>不要选 Homebot Channels 或其他程序在用的应用：飞书会把每条消息随机发给其中一个，消息会丢。</Note>
    </>
  );
}

function Scan({ colors, busy, run, setup: { code, existing } }: StepProps & { setup: NonNullable<Status["setup"]> }) {
  const cancel = useRpc(feishuCancel);
  const left = code?.expiresInSeconds ?? 0;
  return (
    <>
      <SettingsRow
        label={code ? "等待扫码" : "正在连接飞书…"}
        hint={code ? `用手机飞书扫码，${existing ? "选择应用并确认" : "确认新建应用"}。完成后机器人会给你发一条消息。` : undefined}
      />
      {code ? (
        <View style={{ paddingHorizontal: 16, paddingVertical: 12, gap: 12, alignItems: "flex-start" }}>
          <Image source={{ uri: code.qr }} style={{ width: 264, height: 264, borderRadius: 8 }} accessibilityLabel="连接飞书应用的二维码" />
          <ExternalLink href={code.url}>或打开这个链接，例如就在手机上操作时</ExternalLink>
        </View>
      ) : null}
      <SettingsAction
        label={code ? `${left >= 60 ? `${Math.ceil(left / 60)} 分钟` : `${left} 秒`}后过期` : "停止连接"}
        actionLabel="取消"
        disabled={busy}
        onPress={run(() => cancel({}))}
      />
      {existing ? <Note color={colors.foregroundMuted}>不要选 Homebot Channels 或其他程序在用的应用，否则消息会丢。</Note> : null}
    </>
  );
}

function Connected({ colors, busy, run, app, status }: StepProps & { app: NonNullable<Status["app"]>; status: Status }) {
  const test = useRpc(feishuTest);
  const disconnect = useRpc(feishuDisconnect);
  return (
    <>
      <SettingsRow
        label={!app.ready ? "还差一步：给你发第一条消息" : status.seance ? `通灵中：${status.seance}` : "已连接"}
        hint={`应用 ${app.appId}。${status.seance ? "" : "机器人只在通灵期间在线。"}`}
      />
      <SettingsAction label="让机器人给你发一条消息" actionLabel="发送测试消息" disabled={busy} onPress={run(() => test({}), "已发送，请在飞书里查看。")} />
      {app.scanned ? (
        <SettingsAction
          label="断开这台电脑"
          hint="删除保存在这台电脑上的凭据，正在进行的通灵会归位。飞书里的应用会保留，可以再次连接。要换应用，也先断开。"
          actionLabel="断开"
          disabled={busy}
          onPress={run(() => disconnect({}))}
        />
      ) : (
        <Note color={colors.foregroundMuted}>{`使用手写的配置文件 ${status.configPath}，插件不会改动它。要改用扫码连接，请移走这个文件，然后重载插件。`}</Note>
      )}
      <Note color={colors.foregroundMuted}>其他电脑也可以连接同一个应用。不要让 Homebot Channels 或其他程序使用它，否则消息会丢。</Note>
      <View style={{ paddingHorizontal: 16, paddingVertical: 8 }}>
        <ExternalLink href={`https://open.${app.lark ? "larksuite.com" : "feishu.cn"}/app/${app.appId}`}>在飞书开发者后台打开这个应用</ExternalLink>
      </View>
    </>
  );
}
