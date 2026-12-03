// ACP → AcpBridgeEvent 归一化翻译（纯函数，docs/acp-agent-backend.md §5.0）。
// 只做 ACP 保真归一化：剥离 _meta、content block 摊平成 text、null 收敛为缺省；
// 不构造 ZCode SessionEvent（那是 #5 bootstrap facade 的职责）。
import type {
  ContentBlock,
  PromptResponse,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionConfigOption,
  SessionUpdate,
  ToolCallContent,
  ToolCallLocation,
  Usage,
} from "@agentclientprotocol/sdk";
import type {
  AcpBridgeEvent,
  AcpConfigOption,
  AcpPermissionOutcome,
  AcpPermissionRequest,
  AcpToolLocation,
  AcpUsage,
} from "./contract.js";

/** 单个 content block 摊平：text 与内嵌文本资源取文本，image/audio/resource_link 无文本。 */
function flattenContentBlock(block: ContentBlock): string {
  if (block.type === "text") return block.text;
  if (block.type === "resource" && "text" in block.resource) return block.resource.text;
  return "";
}

/** 工具 content 集合里可摊平的文本；diff/terminal 等非文本内容不在此。 */
function flattenToolCallContent(content: ToolCallContent[] | null | undefined): string | undefined {
  if (!content || content.length === 0) return undefined;
  const texts = content
    .filter((item): item is Extract<ToolCallContent, { type: "content" }> => item.type === "content")
    .map((item) => flattenContentBlock(item.content))
    .filter((text) => text.length > 0);
  return texts.length > 0 ? texts.join("\n") : undefined;
}

function translateLocations(
  locations: ToolCallLocation[] | null | undefined,
): AcpToolLocation[] | undefined {
  if (!locations || locations.length === 0) return undefined;
  return locations.map((location) =>
    location.line == null ? { path: location.path } : { path: location.path, line: location.line },
  );
}

function translateUsage(usage: Usage): AcpUsage {
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    totalTokens: usage.totalTokens,
    ...(usage.thoughtTokens != null ? { thoughtTokens: usage.thoughtTokens } : {}),
    ...(usage.cachedReadTokens != null ? { cachedReadTokens: usage.cachedReadTokens } : {}),
    ...(usage.cachedWriteTokens != null ? { cachedWriteTokens: usage.cachedWriteTokens } : {}),
  };
}

/**
 * 归一化一条 sessionUpdate。`config_option_update` 不在 AcpBridgeEvent 契约内
 * （ZCode 无对应投影），返回 null 由调用方忽略。
 */
export function translateSessionUpdate(update: SessionUpdate): AcpBridgeEvent | null {
  switch (update.sessionUpdate) {
    case "user_message_chunk":
    case "agent_message_chunk":
    case "agent_thought_chunk":
      return {
        kind: update.sessionUpdate,
        text: flattenContentBlock(update.content),
        ...(update.messageId != null ? { messageId: update.messageId } : {}),
      };
    case "tool_call": {
      const text = flattenToolCallContent(update.content);
      const locations = translateLocations(update.locations);
      return {
        kind: "tool_call",
        toolCallId: update.toolCallId,
        title: update.title,
        // ACP 规范：tool_call 缺省 status 即 pending。
        status: update.status ?? "pending",
        ...(update.kind != null ? { toolKind: update.kind } : {}),
        ...(update.rawInput !== undefined ? { input: update.rawInput } : {}),
        ...(update.rawOutput !== undefined ? { output: update.rawOutput } : {}),
        ...(text !== undefined ? { text } : {}),
        ...(locations ? { locations } : {}),
      };
    }
    case "tool_call_update": {
      const text = flattenToolCallContent(update.content);
      const locations = translateLocations(update.locations);
      return {
        kind: "tool_call_update",
        toolCallId: update.toolCallId,
        ...(update.status != null ? { status: update.status } : {}),
        ...(update.title != null ? { title: update.title } : {}),
        ...(update.kind != null ? { toolKind: update.kind } : {}),
        ...(update.rawInput !== undefined ? { input: update.rawInput } : {}),
        ...(update.rawOutput !== undefined ? { output: update.rawOutput } : {}),
        ...(text !== undefined ? { text } : {}),
        ...(locations ? { locations } : {}),
      };
    }
    case "plan":
      return {
        kind: "plan",
        entries: update.entries.map((entry) => ({
          content: entry.content,
          status: entry.status,
          priority: entry.priority,
        })),
      };
    case "available_commands_update":
      return {
        kind: "available_commands",
        commands: update.availableCommands.map((command) => ({
          name: command.name,
          description: command.description,
          ...(command.input != null ? { inputHint: command.input.hint } : {}),
        })),
      };
    case "current_mode_update":
      return { kind: "mode_update", modeId: update.currentModeId };
    case "session_info_update":
      return {
        kind: "session_info",
        ...(update.title !== undefined ? { title: update.title } : {}),
        ...(update.updatedAt !== undefined ? { updatedAt: update.updatedAt } : {}),
      };
    case "usage_update":
      return {
        kind: "usage",
        size: update.size,
        used: update.used,
        ...(update.cost != null ? { cost: { amount: update.cost.amount, currency: update.cost.currency } } : {}),
      };
    case "config_option_update":
      return { kind: "config_options", options: normalizeAcpConfigOptions(update.configOptions) };
  }
}

/** session/new、loadSession 响应与 config_option_update 共用的 configOptions 归一化（§18）。 */
export function normalizeAcpConfigOptions(
  options: readonly SessionConfigOption[] | null | undefined,
): AcpConfigOption[] {
  if (!Array.isArray(options)) return [];
  return options.flatMap((option): AcpConfigOption[] => {
    if (!option || typeof option.id !== "string") return [];
    const base = {
      id: option.id,
      name: option.name ?? option.id,
      ...(option.category ? { category: option.category } : {}),
    };
    if (option.type === "boolean") {
      return [
        {
          ...base,
          type: "boolean",
          ...(typeof option.currentValue === "boolean" ? { currentValue: option.currentValue } : {}),
        },
      ];
    }
    // select 组摊平：组内选项与顶层选项同形，UX 不保留组层级。
    const source = (option.options ?? []) as readonly {
      value?: string;
      name?: string;
      description?: string;
      options?: readonly { value?: string; name?: string; description?: string }[];
    }[];
    const flat: { value: string; name?: string; description?: string }[] = source.flatMap((entry) =>
      Array.isArray(entry.options)
        ? (entry.options as { value: string; name?: string; description?: string }[])
        : [entry as { value: string; name?: string; description?: string }],
    );
    return [
      {
        ...base,
        type: "select",
        ...(typeof option.currentValue === "string" ? { currentValue: option.currentValue } : {}),
        options: flat
          .filter((entry) => typeof entry?.value === "string")
          .map((entry) => ({
            value: entry.value,
            name: entry.name ?? entry.value,
            ...(entry.description ? { description: entry.description } : {}),
          })),
      },
    ];
  });
}

/** prompt 返回 → turn_end（usage 可选，null 收敛为缺省）。 */
export function translatePromptResponse(response: PromptResponse): AcpBridgeEvent {
  return {
    kind: "turn_end",
    stopReason: response.stopReason,
    ...(response.usage != null ? { usage: translateUsage(response.usage) } : {}),
  };
}

/** ACP 权限请求 → 归一化请求（facade 据此走 interaction-broker）。 */
export function translatePermissionRequest(
  params: RequestPermissionRequest,
): AcpPermissionRequest {
  return {
    acpSessionId: params.sessionId,
    toolCallId: params.toolCall.toolCallId,
    ...(params.toolCall.title != null ? { title: params.toolCall.title } : {}),
    options: params.options.map((option) => ({
      optionId: option.optionId,
      name: option.name,
      kind: option.kind,
    })),
  };
}

/** 用户裁决 → ACP RequestPermissionResponse。 */
export function translatePermissionOutcome(
  outcome: AcpPermissionOutcome,
): RequestPermissionResponse {
  return outcome.outcome === "cancelled"
    ? { outcome: { outcome: "cancelled" } }
    : { outcome: { outcome: "selected", optionId: outcome.optionId } };
}