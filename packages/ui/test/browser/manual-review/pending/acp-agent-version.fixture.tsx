import { createRoot } from "react-dom/client";
import { ACP_AGENT_CATALOG } from "@zcode/shared";
import type { IServiceAccessor } from "@zcode/services";
import { AcpAgentsSection } from "@/acp-agent-settings/index.js";
import type { AcpAgentVersionInfo } from "@/acp-agent-settings/contract.js";
import { ServiceProvider } from "@/hooks/useServices.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { TabStoreProvider } from "@/store/TabStoreProvider.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import "@/styles.css";

const params = new URLSearchParams(location.search);
const locale = params.get("locale") === "en-US" ? "en-US" : "zh-CN";
localStorage.setItem("zcode-locale-preference", locale);
document.documentElement.className =
  params.get("theme") === "light" ? "theme-zai-light" : "theme-zai-dark dark";

const versions: AcpAgentVersionInfo[] = ACP_AGENT_CATALOG.map((entry) => {
  const base = {
    id: entry.id,
    displayName: entry.displayName,
    registryVersion: null,
    localVersion: null,
    enabled: true,
  };
  switch (entry.id) {
    case "claude-code":
      return {
        ...base,
        installed: false,
        registryVersion: "0.110.0",
        launchSource: "registry",
        upgradeCommand: {
          command: "npm.cmd",
          args: ["install", "-g", "@agentclientprotocol/claude-agent-acp@0.110.0"],
        },
      };
    case "gemini":
      return {
        ...base,
        installed: false,
        registryVersion: "0.71.1",
        launchSource: "missing",
        upgradeCommand: {
          command: "npm.cmd",
          args: ["install", "-g", "@google/gemini-cli@0.71.1"],
        },
      };
    case "opencode":
      return {
        ...base,
        installed: true,
        localVersion: "2.4.2",
        registryVersion: "2.4.2",
        launchSource: "local",
        upgradeCommand: { command: "opencode", args: ["upgrade"] },
      };
    case "kimi":
      return {
        ...base,
        installed: true,
        localVersion: "2.2.0",
        registryVersion: "2.8.0",
        launchSource: "local",
        upgradeCommand: {
          command: "npm.cmd",
          args: ["install", "-g", "@moonshot-ai/kimi-code@2.8.0"],
        },
      };
    case "codex":
      return {
        ...base,
        installed: true,
        localVersion: "2.11.0",
        registryVersion: "2.12.1",
        launchSource: "local",
        upgradeCommand: {
          command: "npm.cmd",
          args: ["install", "-g", "@agentclientprotocol/codex-acp@2.12.1"],
        },
      };
    case "pi":
      return {
        ...base,
        installed: false,
        registryVersion: "0.0.35",
        launchSource: "registry",
        upgradeCommand: null,
      };
    default:
      return { ...base, installed: false, launchSource: "missing", upgradeCommand: null };
  }
});

const services = {
  zcodeAgentService: {
    listCustomAcpAgents: async () => [],
    listAcpAgentVersions: async () => versions,
    listAcpAgentModels: async () => ({
      models: [{ modelId: "fixture-model", name: "Fixture model" }],
      currentModelId: null,
    }),
  },
} as unknown as IServiceAccessor;

createRoot(document.getElementById("root")!).render(
  <ZCodeIntlProvider initialLocale={locale}>
    <ServiceProvider services={services}>
      <TabStoreProvider>
        <TooltipProvider>
          <main className="min-h-screen bg-background p-4 text-foreground">
            <AcpAgentsSection workspacePath="/workspace" />
          </main>
        </TooltipProvider>
      </TabStoreProvider>
    </ServiceProvider>
  </ZCodeIntlProvider>,
);
