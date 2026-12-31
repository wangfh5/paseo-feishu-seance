import type { PluginServerContext } from "@getpaseo/plugin/server";
import { withLastingPaseo } from "./server/lasting-paseo";
import {
  handleBind,
  handleFeishuCancel,
  handleFeishuConnect,
  handleFeishuDisconnect,
  handleFeishuStatus,
  handleFeishuTest,
  handleStatus,
  handleUnbind,
  shutdownSeance,
} from "./server/seance";
import {
  feishuCancel,
  feishuConnect,
  feishuDisconnect,
  feishuStatus,
  feishuTest,
  seanceBind,
  seanceStatus,
  seanceUnbind,
} from "./shared/seance";

export default function contribute(host: PluginServerContext) {
  const server = withLastingPaseo(host);
  server.handle(seanceBind, handleBind);
  server.handle(seanceUnbind, handleUnbind);
  server.handle(seanceStatus, handleStatus);
  server.handle(feishuStatus, handleFeishuStatus);
  server.handle(feishuConnect, handleFeishuConnect);
  server.handle(feishuCancel, handleFeishuCancel);
  server.handle(feishuTest, handleFeishuTest);
  server.handle(feishuDisconnect, handleFeishuDisconnect);
  return () => {
    shutdownSeance();
  };
}
