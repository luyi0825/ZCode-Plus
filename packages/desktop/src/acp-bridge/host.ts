import type { MessagePortMain } from "electron";
import {
  IModelSelectionService,
  IProjectService,
  IZCodeAgentService,
  type ServiceCollection,
} from "@zcode/services";
import { createAcpBridge, type AppControlServiceHandle } from "@zcode/services/node";

/**
 * 把 Main 转来的外部 ACP 客户端端口接到 ACP bridge：请求进 bridge，应答与通知写回端口。
 * 服务未就绪时由调用方关闭端口，这里不排队等待。
 */
export function attachAcpBridgePort(params: {
  port: MessagePortMain;
  services: ServiceCollection | null;
  appControl: AppControlServiceHandle | undefined;
}): void {
  const { port, services, appControl } = params;
  if (!services || !appControl) throw new Error("acp bridge host services unavailable");
  const bridge = createAcpBridge({
    appControl,
    projects: services.get(IProjectService),
    agent: services.get(IZCodeAgentService),
    models: services.get(IModelSelectionService),
    send: (message) => port.postMessage(message),
  });
  const onMessage = (event: { data: unknown }) => void bridge.handle(event.data);
  port.on("message", onMessage);
  port.start();
  port.once("close", () => {
    port.off("message", onMessage);
    void bridge.dispose();
  });
}
