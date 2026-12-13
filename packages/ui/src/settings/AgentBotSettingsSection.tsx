// 设置 › Agent 能力 › Bot（docs/agent-bot-design.md §8.3.1）：功能总开关、新 Bot 默认后端、数据目录（只读）。
// Bot 的全局设置全部在这一页；设置的事实在服务端，这里只发起修改并展示服务端返回的值。
import { RotateCcw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { AgentBotBackendOption, AgentBotSettings } from "@zcode/shared";
import {
  TID_SETTINGS_AGENT_BOT,
  TID_SETTINGS_AGENT_BOT_DATA_DIR,
  TID_SETTINGS_AGENT_BOT_ENABLED,
} from "@zcode/shared/test-ids";
import { agentBotBackendKey } from "@/agent-bot/index.js";
import { Button } from "@/components/ui/button.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { Switch } from "@/components/ui/switch.js";
import { toast } from "@/components/ui/toast.js";
import { useServices } from "@/hooks/useServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { SettingsGroupCard, SettingsRow } from "@/settings/SettingsPageParts.js";

type AgentBotSettingsView = AgentBotSettings & { dataDir: string };

export function AgentBotSettingsSection() {
  const { agentBotRegistryService } = useServices();
  const { intl } = useZCodeIntl();
  const [settings, setSettings] = useState<AgentBotSettingsView | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [backendOptions, setBackendOptions] = useState<AgentBotBackendOption[]>([]);
  // 开关与默认后端各自记录保存中，互不阻塞。
  const [savingEnabled, setSavingEnabled] = useState(false);
  const [savingBackend, setSavingBackend] = useState(false);
  const msg = (id: string) => intl.formatMessage({ id });

  const load = useCallback(async () => {
    try {
      const [nextSettings, nextOptions] = await Promise.all([
        agentBotRegistryService.getSettings(),
        agentBotRegistryService.listBackendOptions(),
      ]);
      setSettings(nextSettings);
      setBackendOptions(nextOptions);
      setLoadFailed(false);
    } catch (error) {
      logger.warn("[agent-bot] 读取 Bot 设置失败", {
        error: error instanceof Error ? error.message : String(error),
      });
      setLoadFailed(true);
    }
  }, [agentBotRegistryService]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (patch: Partial<AgentBotSettings>, stage: "enabled" | "backend") => {
    const setSaving = stage === "enabled" ? setSavingEnabled : setSavingBackend;
    setSaving(true);
    try {
      const saved = await agentBotRegistryService.updateSettings(patch);
      // dataDir 不落盘，updateSettings 不返回它，沿用读取时的值。
      setSettings((current) => (current ? { ...current, ...saved } : current));
      toast(msg("settings.agentBot.saved"));
    } catch (error) {
      logger.warn("[agent-bot] 保存 Bot 设置失败", {
        error: error instanceof Error ? error.message : String(error),
      });
      toast(msg("settings.agentBot.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  if (loadFailed) {
    return (
      <p role="alert" className="flex items-center gap-3 text-ui-base text-foreground-subtle">
        {msg("settings.agentBot.loadFailed")}
        <Button variant="outline" size="sm" onClick={() => void load()}>
          <RotateCcw className="size-3.5" />
          {msg("common.retry")}
        </Button>
      </p>
    );
  }
  if (!settings) {
    return <p className="text-ui-base text-foreground-subtle">{msg("common.loading")}</p>;
  }

  return (
    <div className="space-y-3" data-testid={TID_SETTINGS_AGENT_BOT}>
      <SettingsGroupCard>
        <SettingsRow
          label={msg("settings.agentBot.enabled")}
          description={msg("settings.agentBot.enabledDescription")}
          control={
            <Switch
              data-testid={TID_SETTINGS_AGENT_BOT_ENABLED}
              aria-label={msg("settings.agentBot.enabled")}
              checked={settings.enabled}
              disabled={savingEnabled}
              onCheckedChange={(checked) => void save({ enabled: checked }, "enabled")}
            />
          }
        />
        <SettingsRow
          label={msg("settings.agentBot.defaultBackend")}
          description={msg("settings.agentBot.defaultBackendDescription")}
          control={
            <Select
              value={agentBotBackendKey(settings.defaultBackend)}
              onValueChange={(value) => {
                const backend = backendOptions.find(
                  (option) => agentBotBackendKey(option.backend) === value,
                )?.backend;
                // 选项尚未读到时不会产生新的值；只有选到真实后端才保存。
                if (backend) void save({ defaultBackend: backend }, "backend");
              }}
              disabled={savingBackend}
            >
              <SelectTrigger
                className="w-full min-w-0 justify-between"
                aria-label={msg("settings.agentBot.defaultBackend")}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {backendOptions.map((option) => (
                  <SelectItem
                    key={agentBotBackendKey(option.backend)}
                    value={agentBotBackendKey(option.backend)}
                  >
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
        <SettingsRow
          label={msg("settings.agentBot.dataDir")}
          description={msg("settings.agentBot.dataDirDescription")}
          controlLayout="wide"
          control={
            <code
              data-testid={TID_SETTINGS_AGENT_BOT_DATA_DIR}
              className="block w-full font-mono text-ui-sm text-foreground break-all"
            >
              {settings.dataDir}
            </code>
          }
        />
      </SettingsGroupCard>
    </div>
  );
}
