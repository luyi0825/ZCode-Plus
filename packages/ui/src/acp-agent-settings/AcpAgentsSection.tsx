import { useCallback, useEffect, useState } from "react";
import { ArrowUpCircle, LoaderCircle, Pencil, PlugZap, Trash2 } from "lucide-react";
import { isProxyMethodNotFoundError } from "@zcode/rpc";
import {
  ACP_AGENT_CATALOG,
  type AcpCommitMessageConfig,
  type AcpCustomAgent,
  type AcpDefaultAgentSelection,
} from "@zcode/shared";
import type { AcpAgentVersionInfo } from "./contract.js";
import { AcpDefaultAgentConfig } from "./AcpDefaultAgentConfig.js";
import { CommitMessageConfigSection } from "./CommitMessageConfigSection.js";
import { PromptOptimizationSetting } from "./PromptOptimizationSetting.js";
import { Badge } from "@/components/ui/badge.js";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { Input } from "@/components/ui/input.js";
import { Label } from "@/components/ui/label.js";
import { Switch } from "@/components/ui/switch.js";
import { Textarea } from "@/components/ui/textarea.js";
import { toast } from "@/components/ui/toast.js";
import { useConfirmDialog } from "@/hooks/useConfirmDialog.js";
import { useZCodeAgentService } from "@/hooks/useZCodeAgentService.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { PluginLoadingState } from "@/settings/PluginInstallEmptyState.js";
import { SettingsResourceHeaderActions } from "@/settings/SettingsResourceHeaderActions.js";
import type { AcpAgentsSectionProps } from "./contract.js";

interface AcpAgentFormState {
  editingId: string | null;
  displayName: string;
  command: string;
  argsText: string;
  envText: string;
}

const EMPTY_FORM: AcpAgentFormState = {
  editingId: null,
  displayName: "",
  command: "",
  argsText: "",
  envText: "",
};

function parseArgs(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function parseEnv(text: string): { env: Record<string, string>; invalidLine: number | null } {
  const env: Record<string, string> = {};
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = (lines[index] ?? "").trim();
    if (!line) continue;
    const separator = line.indexOf("=");
    const key = separator > 0 ? line.slice(0, separator).trim() : "";
    if (!key) return { env, invalidLine: index + 1 };
    env[key] = line.slice(separator + 1);
  }
  return { env, invalidLine: null };
}

/**
 * ACP 外部 agent 注册（docs/acp-agent-backend.md §14）：内置目录只读，
 * 自定义条目经 Host CRUD 持久化到 ~/.zcode/v2/acp-agents.json。
 * env 值可能包含凭据：只在编辑表单回显，列表与日志一律不展示。
 */
export function AcpAgentsSection({ workspacePath, workspaceIdentity }: AcpAgentsSectionProps) {
  const { intl } = useZCodeIntl();
  const confirmDialog = useConfirmDialog();
  const agentService = useZCodeAgentService(workspacePath ?? undefined, null, workspaceIdentity);
  const crudSupported = Boolean(
    agentService.listCustomAcpAgents &&
    agentService.saveCustomAcpAgent &&
    agentService.deleteCustomAcpAgent,
  );

  const [agents, setAgents] = useState<AcpCustomAgent[] | null>(null);
  const [versions, setVersions] = useState<AcpAgentVersionInfo[] | null>(null);
  const [defaultAgent, setDefaultAgent] = useState<AcpDefaultAgentSelection | null>(null);
  const [commitMessageConfig, setCommitMessageConfig] = useState<AcpCommitMessageConfig | null>(
    null,
  );
  // RPC 代理对任意方法名都返回调用桩（ProxyChannel.toService），presence 检测识别不了旧 Host；
  // 只能按调用错误的固定消息探测版本偏差（windowController 同款），不支持时不渲染对应配置栏。
  const [defaultAgentSupported, setDefaultAgentSupported] = useState(true);
  const [commitConfigSupported, setCommitConfigSupported] = useState(true);
  const [upgradingId, setUpgradingId] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [form, setForm] = useState<AcpAgentFormState | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!agentService.listCustomAcpAgents) {
      setAgents([]);
      return;
    }
    setRefreshing(true);
    try {
      setAgents(await agentService.listCustomAcpAgents());
      setLoadError(null);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : String(error));
    } finally {
      setRefreshing(false);
    }
    // 默认智能体（§24）：与版本清单同源独立读取，失败不阻断注册列表；旧 Host 按 §24 不渲染配置栏。
    if (agentService.getDefaultAcpAgent) {
      try {
        setDefaultAgent(await agentService.getDefaultAcpAgent());
        setDefaultAgentSupported(true);
      } catch (error) {
        if (isProxyMethodNotFoundError(error, "getDefaultAcpAgent")) {
          setDefaultAgentSupported(false);
        } else {
          setDefaultAgent(null);
        }
      }
    }
    // 提交消息生成配置（docs/git/commit-message-generation-config.md §5）：同口径独立读取；
    // 旧 Host（Method not found）按不支持处理，不渲染该栏，不阻断设置页。
    if (agentService.getCommitMessageConfig) {
      try {
        setCommitMessageConfig(await agentService.getCommitMessageConfig());
        setCommitConfigSupported(true);
      } catch (error) {
        if (isProxyMethodNotFoundError(error, "getCommitMessageConfig")) {
          setCommitConfigSupported(false);
        } else {
          setCommitMessageConfig(null);
        }
      }
    }
    // 版本清单独立失败不阻断注册列表（§20）：registry 离线时仅缺版本徽章。
    if (agentService.listAcpAgentVersions && workspacePath) {
      try {
        setVersions(await agentService.listAcpAgentVersions({ workspacePath, workspaceIdentity }));
      } catch {
        setVersions(null);
      }
    }
  }, [agentService, workspaceIdentity, workspacePath]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const closeForm = useCallback(() => {
    setForm(null);
    setFormError(null);
  }, []);

  const handleSave = useCallback(async () => {
    if (!form || !agentService.saveCustomAcpAgent) return;
    const displayName = form.displayName.trim();
    const command = form.command.trim();
    if (!displayName || !command) {
      setFormError(intl.formatMessage({ id: "settings.acp.form.required" }));
      return;
    }
    const { env, invalidLine } = parseEnv(form.envText);
    if (invalidLine !== null) {
      setFormError(
        intl.formatMessage({ id: "settings.acp.form.envInvalid" }, { line: invalidLine }),
      );
      return;
    }
    const args = parseArgs(form.argsText);
    setSaving(true);
    setFormError(null);
    try {
      await agentService.saveCustomAcpAgent({
        ...(form.editingId ? { id: form.editingId } : {}),
        displayName,
        command,
        ...(args.length > 0 ? { args } : {}),
        ...(Object.keys(env).length > 0 ? { env } : {}),
      });
      closeForm();
      toast(intl.formatMessage({ id: "settings.acp.saved" }));
      await refresh();
    } catch (error) {
      setFormError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  }, [agentService, closeForm, form, intl, refresh]);

  const handleDelete = useCallback(
    async (agent: AcpCustomAgent) => {
      if (!agentService.deleteCustomAcpAgent) return;
      const confirmed = await confirmDialog({
        confirmVariant: "destructive",
        title: intl.formatMessage({ id: "settings.acp.deleteTitle" }),
        description: intl.formatMessage(
          { id: "settings.acp.deleteDescription" },
          { name: agent.displayName },
        ),
        confirmLabel: intl.formatMessage({ id: "common.delete" }),
      });
      if (!confirmed) return;
      try {
        await agentService.deleteCustomAcpAgent(agent.id);
        toast(intl.formatMessage({ id: "settings.acp.deleted" }));
        await refresh();
      } catch (error) {
        toast(error instanceof Error ? error.message : String(error));
      }
    },
    [agentService, confirmDialog, intl, refresh],
  );

  const handleTest = useCallback(
    async (agentBackendId: string) => {
      if (!workspacePath || !agentService.listAcpAgentModels) return;
      setTestingId(agentBackendId);
      try {
        const result = await agentService.listAcpAgentModels({
          workspacePath,
          workspaceIdentity,
          agentBackendId,
        });
        toast(
          result.models.length > 0
            ? intl.formatMessage(
                { id: "settings.acp.testSuccess" },
                { count: result.models.length },
              )
            : intl.formatMessage({ id: "settings.acp.testNoModels" }),
        );
      } catch (error) {
        toast(error instanceof Error ? error.message : String(error));
      } finally {
        setTestingId(null);
      }
    },
    [agentService, intl, workspaceIdentity, workspacePath],
  );

  const testDisabled = !workspacePath || !agentService.listAcpAgentModels;

  const handleUpgrade = useCallback(
    async (info: AcpAgentVersionInfo) => {
      if (!agentService.upgradeAcpAgent || !workspacePath || !info.upgradeCommand) return;
      const confirmed = await confirmDialog({
        title: intl.formatMessage({ id: "settings.acp.upgradeTitle" }),
        description: intl.formatMessage(
          { id: "settings.acp.upgradeDescription" },
          {
            name: info.displayName,
            command: [info.upgradeCommand.command, ...info.upgradeCommand.args].join(" "),
          },
        ),
        confirmLabel: intl.formatMessage({ id: "settings.acp.upgrade" }),
      });
      if (!confirmed) return;
      setUpgradingId(info.id);
      try {
        await agentService.upgradeAcpAgent({
          workspacePath,
          workspaceIdentity,
          agentBackendId: info.id,
        });
        toast(intl.formatMessage({ id: "settings.acp.upgraded" }, { name: info.displayName }));
        await refresh();
      } catch (error) {
        toast(error instanceof Error ? error.message : String(error));
      } finally {
        setUpgradingId(null);
      }
    },
    [agentService, confirmDialog, intl, refresh, workspaceIdentity, workspacePath],
  );

  // 启停开关（§21）：只影响新建会话候选；已创建会话回显/运行不受影响。
  const handleToggleEnabled = useCallback(
    async (agentBackendId: string, enabled: boolean) => {
      if (!agentService.setAcpAgentEnabled) return;
      setTogglingId(agentBackendId);
      try {
        await agentService.setAcpAgentEnabled({ agentBackendId, enabled });
        await refresh();
      } catch (error) {
        toast(error instanceof Error ? error.message : String(error));
      } finally {
        setTogglingId(null);
      }
    },
    [agentService, refresh],
  );

  // 默认智能体（§24）：三元组（后端+模型+思考）任一变更即整组保存；失败回滚并提示。
  // 选「ZCode 原生」= null 恢复原生默认；切后端清空模型/思考（与草稿 §15.3 一致）。
  const persistDefaultAgent = useCallback(
    async (next: AcpDefaultAgentSelection | null) => {
      if (!agentService.setDefaultAcpAgent) return;
      const previous = defaultAgent;
      setDefaultAgent(next);
      try {
        await agentService.setDefaultAcpAgent({ agent: next });
      } catch (error) {
        if (isProxyMethodNotFoundError(error, "setDefaultAcpAgent")) {
          setDefaultAgentSupported(false);
        } else {
          toast(error instanceof Error ? error.message : String(error));
        }
        setDefaultAgent(previous);
      }
    },
    [agentService, defaultAgent],
  );

  // 提交消息生成配置（docs/git/commit-message-generation-config.md）：整组保存，
  // 失败回滚并提示；null = 清除配置回到现状行为。
  const persistCommitMessageConfig = useCallback(
    async (next: AcpCommitMessageConfig | null) => {
      if (!agentService.setCommitMessageConfig) return;
      const previous = commitMessageConfig;
      setCommitMessageConfig(next);
      try {
        await agentService.setCommitMessageConfig({ config: next });
      } catch (error) {
        if (isProxyMethodNotFoundError(error, "setCommitMessageConfig")) {
          setCommitConfigSupported(false);
        } else {
          toast(error instanceof Error ? error.message : String(error));
        }
        setCommitMessageConfig(previous);
      }
    },
    [agentService, commitMessageConfig],
  );
  const renderAgentRow = (entry: { id: string; displayName: string }, custom?: AcpCustomAgent) => {
    const info = versions?.find((row) => row.id === entry.id);
    const enabled = info?.enabled ?? true;
    const available = info?.installed === true || info?.launchSource === "registry";
    const upgradeable =
      info?.upgradeCommand != null &&
      (!available ||
        (info.installed &&
          info.localVersion != null &&
          info.registryVersion != null &&
          info.localVersion !== info.registryVersion));
    const displayVersion =
      (info?.installed ? info.localVersion : undefined) ?? info?.registryVersion;
    return (
      <div
        key={entry.id}
        className="flex items-center gap-3 px-3 py-2.5"
        data-testid="acp-agent-row"
        data-agent-id={entry.id}
      >
        <Switch
          checked={enabled}
          disabled={togglingId !== null || !agentService.setAcpAgentEnabled}
          data-testid="acp-agent-enabled-switch"
          aria-label={intl.formatMessage(
            { id: "settings.acp.toggleAria" },
            { name: entry.displayName },
          )}
          onCheckedChange={(checked) => void handleToggleEnabled(entry.id, checked)}
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate text-ui-base font-medium text-foreground">
              {entry.displayName}
            </span>
            {custom ? null : (
              <Badge variant="secondary">
                {intl.formatMessage({ id: "settings.acp.builtinBadge" })}
              </Badge>
            )}
            {info ? (
              <Badge variant="outline" data-testid="acp-agent-version">
                {displayVersion ??
                  (info.installed
                    ? intl.formatMessage({ id: "settings.acp.versionUnknown" })
                    : intl.formatMessage({ id: "settings.acp.notInstalled" }))}
              </Badge>
            ) : null}
            {info?.installed &&
            info.localVersion != null &&
            info.registryVersion != null &&
            info.localVersion !== info.registryVersion ? (
              <Badge variant="outline" data-testid="acp-agent-registry-version">
                {intl.formatMessage(
                  { id: "settings.acp.registryVersion" },
                  { version: info.registryVersion },
                )}
              </Badge>
            ) : null}
          </div>
          <div className="truncate font-mono text-ui-sm text-foreground-subtle">
            {custom ? [custom.command, ...(custom.args ?? [])].join(" ") : entry.id}
          </div>
        </div>
        {upgradeable ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="acp-agent-upgrade"
            disabled={upgradingId !== null}
            onClick={() => void handleUpgrade(info!)}
          >
            {upgradingId === entry.id ? (
              <LoaderCircle className="animate-spin" data-icon="inline-start" aria-hidden="true" />
            ) : (
              <ArrowUpCircle data-icon="inline-start" aria-hidden="true" />
            )}
            {intl.formatMessage({
              id: info?.installed ? "settings.acp.upgrade" : "settings.acp.install",
            })}
          </Button>
        ) : null}
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="acp-agent-test"
          disabled={testDisabled || testingId !== null}
          onClick={() => void handleTest(entry.id)}
        >
          {testingId === entry.id ? (
            <LoaderCircle className="animate-spin" data-icon="inline-start" aria-hidden="true" />
          ) : (
            <PlugZap data-icon="inline-start" aria-hidden="true" />
          )}
          {intl.formatMessage({ id: "settings.acp.test" })}
        </Button>
        {custom ? (
          <>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              data-testid="acp-agent-edit"
              aria-label={intl.formatMessage({ id: "settings.acp.edit" })}
              onClick={() => {
                setFormError(null);
                setForm({
                  editingId: custom.id,
                  displayName: custom.displayName,
                  command: custom.command,
                  argsText: (custom.args ?? []).join("\n"),
                  envText: Object.entries(custom.env ?? {})
                    .map(([key, value]) => `${key}=${value}`)
                    .join("\n"),
                });
              }}
            >
              <Pencil aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              data-testid="acp-agent-delete"
              aria-label={intl.formatMessage({ id: "settings.acp.delete" })}
              onClick={() => void handleDelete(custom)}
            >
              <Trash2 aria-hidden="true" />
            </Button>
          </>
        ) : null}
      </div>
    );
  };

  return (
    <div className="space-y-6" data-testid="acp-settings-section">
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <div className="flex h-7 items-center gap-1 px-3 text-ui-base font-medium text-foreground">
          <span>{intl.formatMessage({ id: "settings.acp.title" })}</span>
          <span className="text-ui-sm text-foreground-subtle">
            {ACP_AGENT_CATALOG.length + (agents?.length ?? 0)}
          </span>
        </div>
        <div className="ml-auto">
          <SettingsResourceHeaderActions
            onRefresh={() => void refresh()}
            refreshing={refreshing}
            onNew={
              crudSupported
                ? () => {
                    setFormError(null);
                    setForm(EMPTY_FORM);
                  }
                : undefined
            }
            newLabel={intl.formatMessage({ id: "settings.acp.add" })}
            newTestId="acp-agent-add"
            newActionId="settings.acp.add"
          />
        </div>
      </div>

      <p className="text-ui-base/relaxed text-foreground-subtle">
        {intl.formatMessage({ id: "settings.acp.description" })}
      </p>

      {crudSupported ? null : (
        <div className="rounded-lg border border-border bg-input/30 px-3 py-2 text-ui-base text-foreground-subtle">
          {intl.formatMessage({ id: "settings.acp.unsupported" })}
        </div>
      )}

      {loadError ? (
        <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-base text-destructive">
          {loadError}
        </div>
      ) : null}

      <div className="space-y-2">
        <h3 className="text-ui-sm font-medium text-foreground-subtle">
          {intl.formatMessage({ id: "settings.acp.builtinGroup" })}
        </h3>
        <div className="divide-y divide-border rounded-lg border border-border">
          {ACP_AGENT_CATALOG.map((entry) => renderAgentRow(entry))}
        </div>
      </div>

      <div className="space-y-2">
        <h3 className="text-ui-sm font-medium text-foreground-subtle">
          {intl.formatMessage({ id: "settings.acp.customGroup" })}
        </h3>
        {agents === null ? (
          <PluginLoadingState label={intl.formatMessage({ id: "common.loading" })} />
        ) : agents.length === 0 ? (
          <div className="rounded-lg border border-border px-3 py-6 text-center text-ui-base text-foreground-subtle">
            {intl.formatMessage({ id: "settings.acp.empty" })}
          </div>
        ) : (
          <div className="divide-y divide-border rounded-lg border border-border">
            {agents.map((agent) => renderAgentRow(agent, agent))}
          </div>
        )}
        {testDisabled ? (
          <p className="text-ui-sm text-foreground-subtle">
            {intl.formatMessage({ id: "settings.acp.testNeedsWorkspace" })}
          </p>
        ) : null}
      </div>

      {/* 默认智能体（§24）放在注册列表之后：先选 agent，再定默认；旧 Host 探测不支持时不渲染。 */}
      {defaultAgentSupported &&
      agentService.setDefaultAcpAgent &&
      agentService.getDefaultAcpAgent ? (
        <AcpDefaultAgentConfig
          workspacePath={workspacePath}
          workspaceIdentity={workspaceIdentity}
          agentService={agentService}
          defaultAgent={defaultAgent}
          onChange={(next) => void persistDefaultAgent(next)}
        />
      ) : null}

      {/* 提交消息生成（docs/git/commit-message-generation-config.md）：默认智能体下方；旧 Host 不渲染。 */}
      {commitConfigSupported &&
      agentService.setCommitMessageConfig &&
      agentService.getCommitMessageConfig ? (
        <CommitMessageConfigSection
          workspacePath={workspacePath}
          workspaceIdentity={workspaceIdentity}
          agentService={agentService}
          config={commitMessageConfig}
          onChange={(next) => void persistCommitMessageConfig(next)}
        />
      ) : null}

      {/* 提示词优化模型（docs/ui/composer-prompt-optimize.md）：与 ACP crud 能力无关，
          ACP 不可用时仍可配置。 */}
      <PromptOptimizationSetting
        workspacePath={workspacePath}
        workspaceIdentity={workspaceIdentity}
      />

      <Dialog
        open={form !== null}
        onOpenChange={(open) => {
          if (!open && !saving) closeForm();
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {intl.formatMessage({
                id: form?.editingId ? "settings.acp.form.editTitle" : "settings.acp.form.addTitle",
              })}
            </DialogTitle>
            <DialogDescription>
              {intl.formatMessage({ id: "settings.acp.form.description" })}
            </DialogDescription>
          </DialogHeader>
          {form ? (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="acp-agent-form-name">
                  {intl.formatMessage({ id: "settings.acp.form.name" })}
                </Label>
                <Input
                  id="acp-agent-form-name"
                  data-testid="acp-agent-form-name"
                  value={form.displayName}
                  maxLength={120}
                  placeholder={intl.formatMessage({ id: "settings.acp.form.namePlaceholder" })}
                  onChange={(event) => setForm({ ...form, displayName: event.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="acp-agent-form-command">
                  {intl.formatMessage({ id: "settings.acp.form.command" })}
                </Label>
                <Input
                  id="acp-agent-form-command"
                  data-testid="acp-agent-form-command"
                  value={form.command}
                  maxLength={512}
                  placeholder={intl.formatMessage({ id: "settings.acp.form.commandPlaceholder" })}
                  onChange={(event) => setForm({ ...form, command: event.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="acp-agent-form-args">
                  {intl.formatMessage({ id: "settings.acp.form.args" })}
                </Label>
                <Textarea
                  id="acp-agent-form-args"
                  data-testid="acp-agent-form-args"
                  value={form.argsText}
                  rows={3}
                  placeholder={"--acp\n--stdio"}
                  onChange={(event) => setForm({ ...form, argsText: event.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="acp-agent-form-env">
                  {intl.formatMessage({ id: "settings.acp.form.env" })}
                </Label>
                <Textarea
                  id="acp-agent-form-env"
                  data-testid="acp-agent-form-env"
                  value={form.envText}
                  rows={3}
                  placeholder={"API_KEY=..."}
                  onChange={(event) => setForm({ ...form, envText: event.target.value })}
                />
                <p className="text-ui-sm text-foreground-subtle">
                  {intl.formatMessage({ id: "settings.acp.form.envHint" })}
                </p>
              </div>
              {formError ? (
                <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-sm text-destructive">
                  {formError}
                </div>
              ) : null}
            </div>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={closeForm}>
              {intl.formatMessage({ id: "common.cancel" })}
            </Button>
            <Button
              type="button"
              data-testid="acp-agent-form-save"
              disabled={saving || !form?.displayName.trim() || !form?.command.trim()}
              onClick={() => void handleSave()}
            >
              {saving ? (
                <LoaderCircle
                  className="animate-spin"
                  data-icon="inline-start"
                  aria-hidden="true"
                />
              ) : null}
              {intl.formatMessage({ id: "common.save" })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
