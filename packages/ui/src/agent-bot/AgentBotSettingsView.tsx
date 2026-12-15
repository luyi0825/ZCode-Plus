// Bot 设置页（右侧主区，docs/agent-bot-design.md §8.6）：新建 Bot 与 Bot 设置共用，不再用弹窗。
// 表单分「基本 / 模型 / 能力 / 记忆」四个页签，保存对所有页签一起生效；校验失败时切到出错的页签。
// 后端、模型、思考程度同处一个面板：后端决定后两项的候选，切换后端即重置这两项。
// MCP 存 bot 记录，仅内置后端随新会话注入；这些默认值都只影响之后新建的会话。
import { Brain, Check, Cpu, UserRound, Wrench } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";import {
  AGENT_BOT_AVATAR_FACES,
  AGENT_BOT_EVOLUTION_FREQUENCIES,
  ZCODE_AGENT_PROVIDER,
  type AgentBotAvatar as AgentBotAvatarChoice,
  type AgentBotEvolutionFrequency,
  type AgentBotListItem,
  type AgentBotMemoryState,
  type AgentBotMcpServer,
  type AgentBotSaveInput,
  type ModelSelection,
} from "@zcode/shared";
import type { AgentBotSettingsViewProps, AgentBotWorkspaceOption } from "@/agent-bot/contract.js";
import { AgentBotAvatar } from "@/agent-bot/AgentBotAvatar.js";
import { AgentBotFieldHint, AgentBotFieldLabel } from "@/agent-bot/AgentBotFormParts.js";
import { AgentBotMemoryCard } from "@/agent-bot/AgentBotMemoryCard.js";
import { AgentBotMcpServersEditor } from "@/agent-bot/AgentBotMcpServersEditor.js";
import { useAgentBotBackendOptions } from "@/agent-bot/useAgentBotBackendOptions.js";
import { useAgentBotSnapshot } from "@/agent-bot/agentBotStore.js";
import { agentBotBackendKey } from "@/agent-bot/agentBotPresentation.js";
import { Button } from "@/components/ui/button.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { toast } from "@/components/ui/toast.js";
import { Input } from "@/components/ui/input.js";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group.js";
import { Textarea } from "@/components/ui/textarea.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs.js";
import { ModelConfigSelect, type ModelSelectFooterAction } from "@/ModelConfigSelect.js";
import { FACE_COLORS } from "@/components/workflow-timeline/WorkflowAgentFace.js";
import { cn } from "@/components/lib/utils.js";
import { encodeCustomModelValue } from "@/lib/zcodeCustomModelValue.js";
import {
  buildRegistryModelSelectGroups,
  resolveModelDisplayName,
} from "@/lib/modelSelectionGroups.js";
import { resolveModelThoughtOption } from "@/lib/modelThoughtOption.js";
import { parseModelPickerValue } from "@/lib/zcodeSessionProjection.js";
import { thoughtLevelLabelId } from "@/chat-input-toolbar/thoughtLevelLabels.js";
import { useModelSelectionServiceView } from "@/hooks/useModelSelectionView.js";
import { useSkills } from "@/hooks/useSkills.js";
import { useServices } from "@/hooks/useServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";

/** Radix Select 的选项值不能为空字符串，用哨兵表示「不绑定工作区」与「跟随默认」。 */
const NONE = "none";
/** 模型选择器里表示「跟随工作区默认」的值，与会话工具条的约定一致。 */
const INHERIT_MODEL = "inherit";
const BUILTIN_BACKEND = "zcode-cli";
const SELECT_TRIGGER_CLASS = "w-full min-w-0 justify-between";
/** 页签内容的容器：限宽、与页头左对齐，内容超出时只有这一块滚动。 */
const TAB_CONTENT_CLASS =
  "mx-auto flex w-full min-h-0 max-w-3xl flex-1 flex-col gap-4 overflow-y-auto px-4 pb-6 md:px-6";
/** 记忆自动进化的单选值；单选框的值只能是字符串，inherit 对应记录里的 null。 */
const MEMORY_INHERIT = "inherit";
const MEMORY_OPTION_CLASS = "flex items-center gap-2 text-ui-base text-foreground";

/** 页签；保存前校验失败时据此切到出错的页签。 */
type SettingsTab = "basic" | "model" | "capabilities" | "memory";

/** 工作区选项按路径去重；Bot 已绑定但不在当前项目列表里的路径也要保留，不能让保存时静默丢失绑定。 */
function mergeWorkspaceOptions(
  options: AgentBotWorkspaceOption[],
  bound: Pick<AgentBotListItem, "workspacePath" | "workspaceIdentity">,
): AgentBotWorkspaceOption[] {
  if (
    !bound.workspacePath ||
    options.some((option) => option.workspacePath === bound.workspacePath)
  ) {
    return options;
  }
  return [
    ...options,
    {
      workspacePath: bound.workspacePath,
      label: bound.workspacePath,
      ...(bound.workspaceIdentity ? { workspaceIdentity: bound.workspaceIdentity } : {}),
    },
  ];
}

/** 保存前的 MCP 校验：名称与命令 / URL 必填；完全空白的行直接丢弃。 */
function validateMcpServers(servers: AgentBotMcpServer[]): AgentBotMcpServer[] | null {
  const kept = servers.filter(
    (server) =>
      server.name.trim() !== "" ||
      (server.type === "stdio" ? server.command.trim() !== "" : server.url.trim() !== ""),
  );
  const valid = kept.every(
    (server) =>
      server.name.trim() !== "" &&
      (server.type === "stdio" ? server.command.trim() !== "" : server.url.trim() !== ""),
  );
  return valid ? kept : null;
}

export function AgentBotSettingsView({
  botId,
  workspaceOptions,
  catalogWorkspace,
  onOpenManage,
  onOpenDetail,
}: AgentBotSettingsViewProps) {
  const { agentBotRegistryService, agentBotChatService, modelSelectionService } = useServices();
  const { intl } = useZCodeIntl();
  const { bots, settings, loaded } = useAgentBotSnapshot();
  const editing = botId ? (bots.find((bot) => bot.id === botId) ?? null) : null;
  const defaultBackend = settings?.defaultBackend ?? null;
  const msg = (id: string, values?: Record<string, string>) => intl.formatMessage({ id }, values);
  const backendOptions = useAgentBotBackendOptions();
  const options = useMemo(
    () => (editing ? mergeWorkspaceOptions(workspaceOptions, editing) : workspaceOptions),
    [editing, workspaceOptions],
  );
  const [name, setName] = useState(editing?.name ?? "");
  const [workspaceValue, setWorkspaceValue] = useState(editing?.workspacePath ?? NONE);
  const [purpose, setPurpose] = useState(editing?.description ?? "");
  const [backendKey, setBackendKey] = useState(() => {
    const initialBackend = editing?.backend ?? defaultBackend;
    return initialBackend ? agentBotBackendKey(initialBackend) : BUILTIN_BACKEND;
  });
  const [modelSelection, setModelSelection] = useState<ModelSelection | null>(
    editing?.modelSelection ?? null,
  );
  const [acpModelId, setAcpModelId] = useState<string | null>(editing?.acpModelId ?? null);
  const [thoughtLevel, setThoughtLevel] = useState<string | null>(editing?.thoughtLevel ?? null);
  const [skills, setSkills] = useState<string[]>(editing?.skills ?? []);
  const [mcpServers, setMcpServers] = useState<AgentBotMcpServer[]>(editing?.mcpServers ?? []);
  // 记忆自动进化：null 表示跟随全局开关。
  const [autoMemoryEvolution, setAutoMemoryEvolution] = useState<boolean | null>(
    editing?.autoMemoryEvolution ?? null,
  );
  // 头像草稿：null 表示恢复默认（按名称自动配色 + 机器人图标），保存时才提交。
  const [avatar, setAvatar] = useState<AgentBotAvatarChoice | null>(editing?.avatar ?? null);
  const [nameMissing, setNameMissing] = useState(false);
  const [mcpInvalid, setMcpInvalid] = useState(false);
  const [saving, setSaving] = useState(false);
  const [tab, setTab] = useState<SettingsTab>("basic");
  // 进化频率：null 表示跟随全局。
  const [evolutionFrequency, setEvolutionFrequency] = useState<AgentBotEvolutionFrequency | null>(
    editing?.evolutionFrequency ?? null,
  );
  // 记忆卡的事实按需拉取；「立即进化」成功后刷新一次。
  const [memoryState, setMemoryState] = useState<AgentBotMemoryState | null>(null);
  const [memoryBusy, setMemoryBusy] = useState(false);
  const [memoryExpanded, setMemoryExpanded] = useState(false);

  // 设置页打开期间 Bot 被删除时回到管理视图，不在一页失效表单上停留。
  const missing = Boolean(botId) && loaded && !editing;
  useEffect(() => {
    if (missing) onOpenManage();
  }, [missing, onOpenManage]);

  const isBuiltin = backendKey === BUILTIN_BACKEND;
  const backendOption = backendOptions.find(
    (option) => agentBotBackendKey(option.backend) === backendKey,
  );
  // 内置后端没有固定模型清单，沿用会话工具条的模型选择器，目录来自模型注册表。
  const modelRead = useModelSelectionServiceView(isBuiltin ? modelSelectionService : null);
  const modelView = modelRead.state.status === "ready" ? modelRead.state.view : null;
  const modelGroups = useMemo(
    () =>
      modelView
        ? buildRegistryModelSelectGroups(ZCODE_AGENT_PROVIDER, modelView, {
            startPlanBadgeLabel: intl.formatMessage({
              id: "settings.modelProvider.connectionMode.startPlanBadge",
            }),
            apiKeyLabel: intl.formatMessage({ id: "settings.modelProvider.apiKey" }),
            codingPlanLabel: intl.formatMessage({
              id: "settings.modelProvider.connectionMode.codingPlan",
            }),
          })
        : [],
    [intl, modelView],
  );
  const modelValue = modelSelection
    ? encodeCustomModelValue(modelSelection.providerId, modelSelection.modelId)
    : INHERIT_MODEL;
  const workspaceDefaultLabel = msg("agentBot.form.modelDefault");
  const modelLabel =
    modelValue === INHERIT_MODEL
      ? workspaceDefaultLabel
      : (resolveModelDisplayName(modelGroups, modelValue) ?? modelValue);
  // 内置后端的思考档位随所选模型变化，从模型目录读取；ACP 后端用后端选项给出的清单。
  const builtinThoughtLevels = useMemo(() => {
    if (!isBuiltin || !modelView || !modelSelection) return [];
    const thought = resolveModelThoughtOption({
      modelSelectionView: modelView,
      providerId: modelSelection.providerId,
      modelId: modelSelection.modelId,
    });
    return (thought?.options ?? []).map((option) => option.value);
  }, [isBuiltin, modelSelection, modelView]);
  const optionThoughtLevels = backendOption?.thoughtLevels ?? [];
  const thoughtLevels = optionThoughtLevels.length > 0 ? optionThoughtLevels : builtinThoughtLevels;
  const levelLabel = (level: string) => {
    const labelId = thoughtLevelLabelId(level);
    return labelId ? intl.formatMessage({ id: labelId }) : level;
  };
  const skillsCatalog = useSkills({
    workspacePath: catalogWorkspace.workspacePath,
    ...(catalogWorkspace.workspaceIdentity
      ? { workspaceIdentity: catalogWorkspace.workspaceIdentity }
      : {}),
    sessionId: null,
    enabled: Boolean(catalogWorkspace.workspacePath),
  });
  const skillNames = useMemo(
    () => skillsCatalog.skills.map((skill) => skill.name),
    [skillsCatalog.skills],
  );
  const footerActions = useMemo<ModelSelectFooterAction[]>(
    () => [
      {
        key: "agent-bot:model-default",
        label: workspaceDefaultLabel,
        onSelect: () => setModelSelection(null),
        selected: modelValue === INHERIT_MODEL,
      },
    ],
    [modelValue, workspaceDefaultLabel],
  );

  const handleBackendChange = (nextKey: string) => {
    setBackendKey(nextKey);
    // 候选随后端变化，之前选的模型与思考程度不再适用。
    setModelSelection(null);
    setAcpModelId(null);
    setThoughtLevel(null);
  };

  const toggleSkill = (skillName: string) => {
    setSkills((current) =>
      current.includes(skillName)
        ? current.filter((item) => item !== skillName)
        : [...current, skillName],
    );
  };

  // 单选框的值只能是字符串：跟随全局记作 inherit，开启 / 关闭直接用 "true" / "false"。
  const memoryValue = autoMemoryEvolution === null ? MEMORY_INHERIT : String(autoMemoryEvolution);
  const memoryInheritLabel = msg("agentBot.form.autoMemoryEvolutionInherit", {
    state: msg(
      settings?.autoMemoryEvolution
        ? "agentBot.form.autoMemoryEvolutionOn"
        : "agentBot.form.autoMemoryEvolutionOff",
    ),
  });
  // 单个 Bot 的三选一 + 全局开关 = 这台 Bot 的进化是否实际在跑；频率与「立即进化」跟随它。
  const evolutionOn =
    autoMemoryEvolution === null ? (settings?.autoMemoryEvolution ?? false) : autoMemoryEvolution;
  const frequencyValue = evolutionFrequency ?? MEMORY_INHERIT;
  const frequencyInheritLabel = msg("agentBot.form.frequencyInherit", {
    state: msg(`agentBot.form.frequency.${settings?.evolutionFrequency ?? "daily"}`),
  });

  const memoryBotId = editing?.id ?? null;
  const refreshMemory = useCallback(async () => {
    if (!memoryBotId) return;
    const state = await agentBotChatService.memoryState(memoryBotId).catch(() => null);
    if (state) setMemoryState(state);
  }, [agentBotChatService, memoryBotId]);
  useEffect(() => {
    void refreshMemory();
  }, [refreshMemory]);

  async function handleEvolveNow(): Promise<void> {
    if (!editing) return;
    setMemoryBusy(true);
    try {
      await agentBotChatService.evolveMemoryNow(editing.id);
      toast(msg("agentBot.form.memory.evolveDone"));
      await refreshMemory();
    } catch (error) {
      toast(
        msg("agentBot.actionFailed", {
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    } finally {
      setMemoryBusy(false);
    }
  }

  const close = () => {
    if (editing) onOpenDetail(editing.id);
    else onOpenManage();
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      // 出错的字段不在当前页签时先切过去，用户才看得到提示。
      setNameMissing(true);
      setTab("basic");
      return;
    }
    const validMcp = validateMcpServers(mcpServers);
    setMcpInvalid(validMcp === null);
    if (validMcp === null) {
      setTab("capabilities");
      return;
    }
    const workspace = options.find((option) => option.workspacePath === workspaceValue);
    // 使命只在新建或有修改时提交，避免把服务端解析出的第一段原样写回 SOUL.md。
    const trimmedPurpose = purpose.trim();
    const purposeChanged = editing ? trimmedPurpose !== (editing.description ?? "") : true;
    const input: AgentBotSaveInput = {
      name: trimmedName,
      avatar,
      // 后端选项尚未读到时不改后端，由服务端沿用默认值或现有值。
      ...(backendOption ? { backend: backendOption.backend } : {}),
      modelSelection: isBuiltin ? modelSelection : null,
      acpModelId: isBuiltin ? null : acpModelId,
      thoughtLevel,
      skills,
      mcpServers: validMcp,
      autoMemoryEvolution,
      evolutionFrequency,
      workspacePath: workspace?.workspacePath ?? null,
      workspaceIdentity: workspace?.workspaceIdentity ?? null,
      ...(purposeChanged && trimmedPurpose ? { purpose: trimmedPurpose } : {}),
    };
    setSaving(true);
    try {
      if (editing) {
        await agentBotRegistryService.update(editing.id, input);
        toast(msg("agentBot.form.saved"));
        onOpenDetail(editing.id);
      } else {
        const created = await agentBotRegistryService.create(input);
        toast(msg("agentBot.form.created", { name: trimmedName }));
        onOpenDetail(created.id);
      }
    } catch (error) {
      logger.warn("[agent-bot] 保存 Bot 失败", { error: String(error) });
      toast(
        msg("agentBot.actionFailed", {
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div data-testid="agent-bot-settings-view" className="flex min-h-0 flex-1 flex-col">
      <form className="flex min-h-0 flex-1 flex-col" onSubmit={(event) => void handleSubmit(event)}>
        <div className="mx-auto flex w-full max-w-3xl items-center gap-3 px-4 pt-4 md:px-6 md:pt-6">
          <h1 className="min-w-0 flex-1 text-ui-lg font-medium text-foreground">
            {msg(editing ? "agentBot.form.settingsTitle" : "agentBot.form.createTitle")}
          </h1>
          <Button type="button" variant="secondary" onClick={close}>
            {msg("common.cancel")}
          </Button>
          <Button type="submit" disabled={saving} data-testid="agent-bot-settings-save">
            {msg(editing ? "common.save" : "agentBot.form.submitCreate")}
          </Button>
        </div>
        <Tabs
          value={tab}
          onValueChange={(value) => setTab(value as SettingsTab)}
          className="gap-4 pt-4"
        >
          <div className="mx-auto w-full max-w-3xl overflow-x-auto px-4 md:px-6">
            <TabsList>
              <TabsTrigger value="basic">
                <UserRound className="size-3.5" aria-hidden="true" />
                {msg("agentBot.form.tab.basic")}
              </TabsTrigger>
              <TabsTrigger value="model">
                <Cpu className="size-3.5" aria-hidden="true" />
                {msg("agentBot.form.tab.model")}
              </TabsTrigger>
              <TabsTrigger value="capabilities">
                <Wrench className="size-3.5" aria-hidden="true" />
                {msg("agentBot.form.tab.capabilities")}
              </TabsTrigger>
              <TabsTrigger value="memory">
                <Brain className="size-3.5" aria-hidden="true" />
                {msg("agentBot.form.tab.memory")}
              </TabsTrigger>
            </TabsList>
          </div>
          <TabsContent value="basic" className={TAB_CONTENT_CLASS}>
            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              <div className="min-w-0">
                <AgentBotFieldLabel>{msg("agentBot.form.name")}</AgentBotFieldLabel>
                <Input
                  size="lg"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder={msg("agentBot.form.namePlaceholder")}
                  aria-label={msg("agentBot.form.name")}
                  aria-invalid={nameMissing || undefined}
                  autoFocus
                />
                {nameMissing ? (
                  <p role="alert" className="mt-1.5 text-ui-sm text-destructive">
                    {msg("agentBot.form.nameRequired")}
                  </p>
                ) : null}
              </div>
              <div className="min-w-0">
                <AgentBotFieldLabel optional>{msg("agentBot.form.workspace")}</AgentBotFieldLabel>
                <Select value={workspaceValue} onValueChange={setWorkspaceValue}>
                  <SelectTrigger
                    size="lg"
                    className={SELECT_TRIGGER_CLASS}
                    aria-label={msg("agentBot.form.workspace")}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>{msg("agentBot.form.workspaceUnbound")}</SelectItem>
                    {options.map((option) => (
                      <SelectItem key={option.workspacePath} value={option.workspacePath}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="min-w-0">
              <AgentBotFieldLabel>{msg("agentBot.form.avatar")}</AgentBotFieldLabel>
              <div className="flex flex-wrap items-start gap-3 rounded-xl border border-border bg-surface p-3">
                <AgentBotAvatar
                  name={name.trim() || editing?.name || ""}
                  avatar={avatar}
                  className="size-14 shrink-0 rounded-xl"
                />
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="w-7 shrink-0 text-ui-sm text-foreground-subtle">
                      {msg("agentBot.form.avatarFace")}
                    </span>
                    {AGENT_BOT_AVATAR_FACES.map((face) => (
                      <button
                        key={face}
                        type="button"
                        aria-pressed={avatar?.face === face}
                        aria-label={msg(`agentBot.face.${face}`)}
                        title={msg(`agentBot.face.${face}`)}
                        className={cn(
                          "rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/30",
                          avatar?.face === face && "ring-2 ring-foreground/60",
                        )}
                        onClick={() => setAvatar({ face, color: avatar?.color ?? null })}
                      >
                        <AgentBotAvatar
                          name={name.trim() || editing?.name || ""}
                          avatar={{ face, color: avatar?.color ?? null }}
                          className="size-7"
                        />
                      </button>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="w-7 shrink-0 text-ui-sm text-foreground-subtle">
                      {msg("agentBot.form.avatarColor")}
                    </span>
                    {FACE_COLORS.map((color) => (
                      <button
                        key={color}
                        type="button"
                        aria-pressed={avatar?.color === color}
                        aria-label={color}
                        title={color}
                        className={cn(
                          "size-5 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/30",
                          avatar?.color === color && "ring-2 ring-foreground/60",
                        )}
                        style={{ backgroundColor: color }}
                        onClick={() => setAvatar({ face: avatar?.face ?? null, color })}
                      />
                    ))}
                    <Button
                      type="button"
                      variant="link"
                      size="sm"
                      className="ml-auto px-0"
                      onClick={() => setAvatar(null)}
                    >
                      {msg("agentBot.form.avatarReset")}
                    </Button>
                  </div>
                </div>
              </div>
              <AgentBotFieldHint>{msg("agentBot.form.avatarHint")}</AgentBotFieldHint>
            </div>
            <div className="min-w-0">
              <AgentBotFieldLabel>{msg("agentBot.form.purpose")}</AgentBotFieldLabel>
              <Textarea
                value={purpose}
                onChange={(event) => setPurpose(event.target.value)}
                placeholder={msg("agentBot.form.purposePlaceholder")}
                aria-label={msg("agentBot.form.purpose")}
                rows={3}
                className="min-h-20 bg-input"
              />
              <AgentBotFieldHint>{msg("agentBot.form.purposeHint")}</AgentBotFieldHint>
            </div>
          </TabsContent>
          <TabsContent value="model" className={TAB_CONTENT_CLASS}>
            <div className="min-w-0">
              <AgentBotFieldLabel>{msg("agentBot.form.backendGroup")}</AgentBotFieldLabel>
              <div className="grid min-w-0 gap-2 rounded-xl border border-border bg-surface p-3 sm:grid-cols-[1.4fr_1fr_0.9fr]">
                <div className="flex min-w-0 flex-col gap-1">
                  <span className="text-ui-sm text-foreground-subtle">
                    {msg("agentBot.form.backend")}
                  </span>
                  <Select value={backendKey} onValueChange={handleBackendChange}>
                    <SelectTrigger
                      size="lg"
                      className={SELECT_TRIGGER_CLASS}
                      aria-label={msg("agentBot.form.backend")}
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
                </div>
                <div className="flex min-w-0 flex-col gap-1">
                  <span className="text-ui-sm text-foreground-subtle">
                    {msg("agentBot.form.model")}
                  </span>
                  {isBuiltin ? (
                    <ModelConfigSelect
                      modelGroups={modelGroups}
                      normalizedValue={modelValue}
                      triggerLabel={modelLabel}
                      showManageModelsAction={false}
                      lockReasonMessage=""
                      isItemLocked={() => false}
                      onValueChange={(value) => {
                        setModelSelection(
                          value === INHERIT_MODEL ? null : parseModelPickerValue(value),
                        );
                        setThoughtLevel(null);
                      }}
                      footerActions={footerActions}
                      manageModelsLabel={msg("chat.toolbar.model.manageModels")}
                      contentSide="top"
                      contentAlign="start"
                      focusSelectorOnClose={null}
                      labelVisibilityClassName="inline-flex min-w-0"
                      triggerClassName="h-7 w-full min-w-0 justify-between rounded-md border border-input-border bg-input px-2 text-foreground hover:border-input-border-hover hover:bg-input focus-visible:border-input-border-focused focus-visible:bg-input-focused"
                      triggerLabelClassName="inline-flex min-w-0 truncate text-left"
                      disabled={saving}
                    />
                  ) : (
                    <Select
                      value={acpModelId ?? NONE}
                      onValueChange={(value) => {
                        setAcpModelId(value === NONE ? null : value);
                        setThoughtLevel(null);
                      }}
                    >
                      <SelectTrigger
                        size="lg"
                        className={SELECT_TRIGGER_CLASS}
                        aria-label={msg("agentBot.form.model")}
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={NONE}>{msg("agentBot.form.followDefault")}</SelectItem>
                        {(backendOption?.modelIds ?? []).map((modelId) => (
                          <SelectItem key={modelId} value={modelId}>
                            {modelId}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </div>
                <div className="flex min-w-0 flex-col gap-1">
                  <span className="text-ui-sm text-foreground-subtle">
                    {msg("agentBot.form.thoughtLevel")}
                  </span>
                  <Select
                    value={thoughtLevel ?? NONE}
                    onValueChange={(value) => setThoughtLevel(value === NONE ? null : value)}
                    disabled={thoughtLevels.length === 0}
                  >
                    <SelectTrigger
                      size="lg"
                      className={SELECT_TRIGGER_CLASS}
                      aria-label={msg("agentBot.form.thoughtLevel")}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE}>{msg("agentBot.form.followDefault")}</SelectItem>
                      {thoughtLevels.map((level) => (
                        <SelectItem key={level} value={level}>
                          {levelLabel(level)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <AgentBotFieldHint>{msg("agentBot.form.backendHint")}</AgentBotFieldHint>
            </div>
          </TabsContent>
          <TabsContent value="capabilities" className={TAB_CONTENT_CLASS}>
            <div className="min-w-0">
              <AgentBotFieldLabel optional>{msg("agentBot.form.skills")}</AgentBotFieldLabel>
              <div className="flex min-w-0 flex-wrap gap-1.5">
                {/* 已选但不在当前目录里的技能（例如换了工作区）排在最后，保留为可取消的标签。 */}
                {[
                  ...skillNames,
                  ...skills.filter((skillName) => !skillNames.includes(skillName)),
                ].map((skillName) => {
                  const selected = skills.includes(skillName);
                  return (
                    <Button
                      key={skillName}
                      type="button"
                      variant={selected ? "secondary" : "outline"}
                      size="sm"
                      aria-pressed={selected}
                      onClick={() => toggleSkill(skillName)}
                    >
                      {selected ? <Check className="size-3" aria-hidden="true" /> : null}
                      {skillName}
                    </Button>
                  );
                })}
              </div>
              <AgentBotFieldHint>{msg("agentBot.form.skillsHint")}</AgentBotFieldHint>
            </div>
            <AgentBotMcpServersEditor
              servers={mcpServers}
              disabled={!isBuiltin}
              onChange={setMcpServers}
            />
            {mcpInvalid ? (
              <p role="alert" className="text-ui-sm text-destructive">
                {msg("agentBot.mcp.invalid")}
              </p>
            ) : null}
          </TabsContent>
          <TabsContent value="memory" className={TAB_CONTENT_CLASS}>
            <div className="min-w-0">
              <AgentBotFieldLabel>{msg("agentBot.form.autoMemoryEvolution")}</AgentBotFieldLabel>
              <RadioGroup
                value={memoryValue}
                onValueChange={(value) =>
                  setAutoMemoryEvolution(value === MEMORY_INHERIT ? null : value === "true")
                }
                className="flex flex-wrap items-center gap-x-6 gap-y-2"
                aria-label={msg("agentBot.form.autoMemoryEvolution")}
              >
                <label className={MEMORY_OPTION_CLASS}>
                  <RadioGroupItem value={MEMORY_INHERIT} />
                  {memoryInheritLabel}
                </label>
                <label className={MEMORY_OPTION_CLASS}>
                  <RadioGroupItem value="true" />
                  {msg("agentBot.form.autoMemoryEvolutionOn")}
                </label>
                <label className={MEMORY_OPTION_CLASS}>
                  <RadioGroupItem value="false" />
                  {msg("agentBot.form.autoMemoryEvolutionOff")}
                </label>
              </RadioGroup>
              <AgentBotFieldHint>{msg("agentBot.form.autoMemoryEvolutionHint")}</AgentBotFieldHint>
            </div>
            <div className="min-w-0">
              <AgentBotFieldLabel>{msg("agentBot.form.evolutionFrequency")}</AgentBotFieldLabel>
              <Select
                value={frequencyValue}
                onValueChange={(value) =>
                  setEvolutionFrequency(
                    value === MEMORY_INHERIT ? null : (value as AgentBotEvolutionFrequency),
                  )
                }
                disabled={!evolutionOn || saving}
                aria-label={msg("agentBot.form.evolutionFrequency")}
              >
                <SelectTrigger
                  size="lg"
                  className={SELECT_TRIGGER_CLASS}
                  aria-label={msg("agentBot.form.evolutionFrequency")}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={MEMORY_INHERIT}>{frequencyInheritLabel}</SelectItem>
                  {AGENT_BOT_EVOLUTION_FREQUENCIES.map((frequency) => (
                    <SelectItem key={frequency} value={frequency}>
                      {msg(`agentBot.form.frequency.${frequency}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <AgentBotFieldHint>{msg("agentBot.form.evolutionFrequencyHint")}</AgentBotFieldHint>
            </div>
            {editing ? (
              <AgentBotMemoryCard
                state={memoryState}
                busy={memoryBusy}
                evolutionOn={evolutionOn}
                expanded={memoryExpanded}
                onEvolveNow={() => void handleEvolveNow()}
                onToggleExpanded={setMemoryExpanded}
              />
            ) : null}
          </TabsContent>
        </Tabs>
      </form>
    </div>
  );
}
