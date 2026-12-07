import type {
  AcpCommitMessageConfig,
  AcpDefaultAgentSelection,
  GitCommitMessageConversationContext,
  GitDiffResult,
  GitFileChange,
  Locale,
  ZCodeWorkspaceGenerateTextParams,
} from "@zcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";

const MAX_PROMPT_FILES = 20;
const MAX_DIFF_FILES = 8;
const MAX_DIFF_CHARS = 12_000;
const MAX_DIFF_CHARS_PER_FILE = 2_000;
const MAX_CONVERSATION_CONTEXT_MESSAGES = 12;
const MAX_CONVERSATION_CONTEXT_CHARS = 4_000;
const MAX_CONVERSATION_CONTEXT_CHARS_PER_MESSAGE = 600;
// 整体上限按详略档位（docs/git/commit-message-generation-config.md §4）：
// concise/standard 维持现状 1000；detailed 允许分点 body 放宽到 4000。
const MAX_COMMIT_MESSAGE_CHARS = 1_000;
const MAX_COMMIT_MESSAGE_CHARS_DETAILED = 4_000;
const COMMIT_MESSAGE_QUERY_SOURCE = "git_commit_message";

type CommitMessageDetailLevel = NonNullable<AcpCommitMessageConfig["detailLevel"]>;

const CONVENTIONAL_COMMIT_RE =
  /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([^)]+\))?!?: .{1,100}$/;

export interface GitCommitMessageCurrentModelProvider {
  readCurrentModel(params: {
    workspacePath: string;
    workspaceIdentity?: string;
  }): Promise<ZCodeWorkspaceGenerateTextParams["selection"] | null>;
}

export interface GitCommitMessageTextGenerator {
  generateText(params: {
    workspacePath: string;
    workspaceIdentity?: string;
    selection: ZCodeWorkspaceGenerateTextParams["selection"];
    prompt: string;
    querySource: string;
  }): Promise<{ text: string; selection: ZCodeWorkspaceGenerateTextParams["selection"] }>;
}

export interface GitCommitMessageAcpTextGenerator {
  generateText(params: {
    workspacePath: string;
    workspaceIdentity?: string;
    agentBackendId: string;
    modelId?: string;
    thoughtLevel?: string;
    prompt: string;
    querySource: string;
  }): Promise<{ text: string }>;
}

export interface GitCommitMessageConfigProvider {
  readConfig(): Promise<AcpCommitMessageConfig | null>;
}

export interface GitCommitMessageGeneratorOptions {
  currentModelProvider: GitCommitMessageCurrentModelProvider;
  textGenerator: GitCommitMessageTextGenerator;
  /** 提交消息生成配置（docs/git/commit-message-generation-config.md）；缺席 = 不读配置（现状）。 */
  configProvider?: GitCommitMessageConfigProvider;
  /** 一次性 ACP 生成端口；配置选了 acp 分支但端口缺席（旧 Host）→ 可读错误。 */
  acpTextGenerator?: GitCommitMessageAcpTextGenerator;
  logger?: ServiceLogger;
}

export class GitCommitMessageGenerationError extends Error {
  constructor(
    message: string,
    readonly reason: "model-unavailable" | "request-failed" | "invalid-output",
    readonly detail?: string,
  ) {
    super(message);
    this.name = "GitCommitMessageGenerationError";
  }
}

export class GitCommitMessageGenerator {
  constructor(private readonly options: GitCommitMessageGeneratorOptions) {}

  async generate(params: {
    workspacePath: string;
    workspaceIdentity?: string;
    branchName: string | null;
    locale?: Locale;
    files: readonly GitFileChange[];
    diffs: readonly GitDiffResult[];
    conversationContext?: GitCommitMessageConversationContext;
  }): Promise<{ message: string; providerId: string; model: string }> {
    const config = await this.readConfigSafe();
    const selection = config?.selection;

    const prompt = buildGitCommitMessageGenerationPrompt({
      branchName: params.branchName,
      locale: params.locale,
      files: params.files,
      diffs: params.diffs,
      conversationContext: params.conversationContext,
      ...(config?.promptSuffix ? { promptSuffix: config.promptSuffix } : {}),
      ...(config?.detailLevel ? { detailLevel: config.detailLevel } : {}),
    });

    // 分流（docs/git/commit-message-generation-config.md §4）：acp → 一次性 ACP 生成；
    // native 指定模型 → 该 selection；其余 → 现状（当前会话模型）。
    if (selection?.kind === "acp") {
      return await this.generateWithAcp(params, selection, prompt, config);
    }

    const selectionForNative =
      selection?.kind === "native" && selection.modelSelection
        ? selection.modelSelection
        : await this.resolveCurrentModel(params);

    this.options.logger?.info(undefined, "开始生成 Git 提交消息", {
      workspacePath: params.workspacePath,
      workspaceIdentity: params.workspaceIdentity,
      providerId: selectionForNative.providerId,
      model: selectionForNative.modelId,
      detailLevel: config?.detailLevel ?? "standard",
      promptSuffix: Boolean(config?.promptSuffix),
      fileCount: params.files.length,
      diffCount: params.diffs.length,
      conversationMessageCount: params.conversationContext?.messages.length ?? 0,
      conversationOmittedMessageCount: params.conversationContext?.omittedMessageCount ?? 0,
    });

    const rawMessage = await this.complete({
      workspacePath: params.workspacePath,
      workspaceIdentity: params.workspaceIdentity,
      selection: selectionForNative,
      prompt,
    });
    return this.validateAndReturn({
      rawMessage,
      providerId: selectionForNative.providerId,
      model: selectionForNative.modelId,
      detailLevel: config?.detailLevel,
    });
  }

  private async generateWithAcp(
    params: {
      workspacePath: string;
      workspaceIdentity?: string;
      files: readonly GitFileChange[];
      diffs: readonly GitDiffResult[];
      conversationContext?: GitCommitMessageConversationContext;
    },
    selection: Extract<AcpDefaultAgentSelection, { kind: "acp" }>,
    prompt: string,
    config: AcpCommitMessageConfig | null,
  ): Promise<{ message: string; providerId: string; model: string }> {
    if (!this.options.acpTextGenerator) {
      // 配置指向 acp 但 Host 未提供一次性生成端口（旧 Host / 远端）：显式失败，不静默回落。
      throw new GitCommitMessageGenerationError(
        "当前版本不支持通过 ACP agent 生成提交消息，请升级后重试。",
        "model-unavailable",
      );
    }
    const providerId = `acp:${selection.agentBackendId}`;
    const model = selection.modelId ?? "(agent default)";
    this.options.logger?.info(undefined, "开始生成 Git 提交消息（ACP）", {
      workspacePath: params.workspacePath,
      workspaceIdentity: params.workspaceIdentity,
      providerId,
      model,
      thoughtLevel: selection.thoughtLevel,
      detailLevel: config?.detailLevel ?? "standard",
      promptSuffix: Boolean(config?.promptSuffix),
      fileCount: params.files.length,
      diffCount: params.diffs.length,
      conversationMessageCount: params.conversationContext?.messages.length ?? 0,
      conversationOmittedMessageCount: params.conversationContext?.omittedMessageCount ?? 0,
    });
    let rawMessage: string;
    try {
      const result = await this.options.acpTextGenerator.generateText({
        workspacePath: params.workspacePath,
        ...(params.workspaceIdentity ? { workspaceIdentity: params.workspaceIdentity } : {}),
        agentBackendId: selection.agentBackendId,
        ...(selection.modelId ? { modelId: selection.modelId } : {}),
        ...(selection.thoughtLevel ? { thoughtLevel: selection.thoughtLevel } : {}),
        prompt,
        querySource: COMMIT_MESSAGE_QUERY_SOURCE,
      });
      rawMessage = normalizeModelText(result.text);
    } catch (error) {
      if (error instanceof GitCommitMessageGenerationError) {
        throw error;
      }
      throw new GitCommitMessageGenerationError(
        "ACP 生成请求失败。",
        "request-failed",
        error instanceof Error ? error.message : String(error),
      );
    }
    return this.validateAndReturn({
      rawMessage,
      providerId,
      model,
      detailLevel: config?.detailLevel,
    });
  }

  private async validateAndReturn(params: {
    rawMessage: string;
    providerId: string;
    model: string;
    detailLevel?: CommitMessageDetailLevel;
  }): Promise<{ message: string; providerId: string; model: string }> {
    const validation = validateGeneratedGitCommitMessage(params.rawMessage, params.detailLevel);
    if (!validation.ok) {
      // 模型可能重复 prompt 或返回解释性长文本，直接塞给 UI 会让错误提示失控。
      // 这里只保留短 preview 给用户，完整模型调用细节由 agent runtime 的模型日志记录。
      this.options.logger?.debug(undefined, "模型生成的 Git 提交消息不合规", {
        providerId: params.providerId,
        model: params.model,
        detailLevel: params.detailLevel ?? "standard",
        reason: validation.reason,
        preview: validation.preview,
      });
      throw new GitCommitMessageGenerationError(
        "模型没有返回可用的 Conventional Commit 提交消息。",
        "invalid-output",
        validation.preview,
      );
    }

    return {
      message: validation.message,
      providerId: params.providerId,
      model: params.model,
    };
  }

  /** 配置读取失败（远端/旧 Host/IO 异常）按无配置处理，不阻断现状生成路径。 */
  private async readConfigSafe(): Promise<AcpCommitMessageConfig | null> {
    if (!this.options.configProvider) return null;
    try {
      return await this.options.configProvider.readConfig();
    } catch (error) {
      this.options.logger?.warn(undefined, "读取提交消息生成配置失败，按现状配置处理", {
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  private async resolveCurrentModel(params: {
    workspacePath: string;
    workspaceIdentity?: string;
  }): Promise<ZCodeWorkspaceGenerateTextParams["selection"]> {
    const currentModel = await this.options.currentModelProvider.readCurrentModel({
      workspacePath: params.workspacePath,
      workspaceIdentity: params.workspaceIdentity,
    });
    const modelId = currentModel?.modelId?.trim();
    const providerId = currentModel?.providerId?.trim();
    const options = currentModel?.options;
    if (!providerId || !modelId) {
      throw new GitCommitMessageGenerationError("未读取到当前模型。", "model-unavailable");
    }
    return {
      providerId,
      modelId,
      ...(options
        ? {
            options: {
              ...options,
            },
          }
        : {}),
    };
  }

  private async complete(params: {
    workspacePath: string;
    workspaceIdentity?: string;
    selection: ZCodeWorkspaceGenerateTextParams["selection"];
    prompt: string;
  }): Promise<string> {
    try {
      const result = await this.options.textGenerator.generateText({
        workspacePath: params.workspacePath,
        ...(params.workspaceIdentity ? { workspaceIdentity: params.workspaceIdentity } : {}),
        selection: params.selection,
        prompt: params.prompt,
        querySource: COMMIT_MESSAGE_QUERY_SOURCE,
      });
      return normalizeModelText(result.text);
    } catch (error) {
      if (error instanceof GitCommitMessageGenerationError) {
        throw error;
      }
      throw new GitCommitMessageGenerationError(
        "模型请求失败。",
        "request-failed",
        error instanceof Error ? error.message : String(error),
      );
    }
  }
}

function buildGitCommitMessageGenerationPrompt(params: {
  branchName: string | null;
  locale?: Locale;
  files: readonly GitFileChange[];
  diffs: readonly GitDiffResult[];
  conversationContext?: GitCommitMessageConversationContext;
  promptSuffix?: string;
  detailLevel?: CommitMessageDetailLevel;
}): string {
  const normalizedBranchName = params.branchName?.trim() || "(detached or unknown)";
  const language = resolveCommitMessageLanguage(params.locale);
  const visibleFiles = params.files.slice(0, MAX_PROMPT_FILES);
  const omittedFileCount = Math.max(0, params.files.length - visibleFiles.length);
  const fileSummary = visibleFiles
    .map((file) => `- ${file.kind} ${file.repoRelativePath} (+${file.added}/-${file.removed})`)
    .join("\n");
  const diffSummary = buildDiffSummary(params.diffs);
  const conversationSummary = buildConversationContextSummary(params.conversationContext);
  // 详略档位规则段（docs/git/commit-message-generation-config.md §4）：standard 不加段（现状）。
  const detailRules = commitMessageDetailRules(params.detailLevel);

  return [
    "Write exactly one Git commit message for the workspace changes below.",
    "Return only the commit message text.",
    "",
    "Hard requirements:",
    "- The first line must be a valid Conventional Commit subject.",
    "- Use one of: feat, fix, docs, style, refactor, perf, test, build, ci, chore, revert.",
    "- Keep the Conventional Commit type and optional scope in English.",
    "- Write the subject and any body in the current language.",
    "- Keep the subject under 72 characters.",
    "- Use the current session conversation context only to infer user intent.",
    "- Do not mention the conversation, chat, prompt, or user request explicitly.",
    "- Do not explain your reasoning.",
    "- Do not repeat these instructions.",
    ...(detailRules.length > 0 ? ["", "Detail level:", ...detailRules] : []),
    "",
    `Current branch: ${normalizedBranchName}`,
    `Current language: ${language}`,
    "",
    "Current session conversation context:",
    conversationSummary || "(not provided)",
    "",
    "Changed files:",
    fileSummary || "- (no file summary available)",
    omittedFileCount > 0 ? `- ... ${omittedFileCount} more files` : "",
    "",
    "Diff excerpts:",
    diffSummary || "(diff unavailable; infer only from the changed file summary)",
    // 附加提示词（用户配置）始终在模板末尾：作为额外要求追加，不替换内置格式约束。
    ...(params.promptSuffix?.trim()
      ? ["", "Additional requirements:", params.promptSuffix.trim()]
      : []),
  ]
    .filter((line) => line !== "")
    .join("\n");
}

function commitMessageDetailRules(detailLevel?: CommitMessageDetailLevel): string[] {
  if (detailLevel === "concise") {
    return [
      "- Return exactly one line: the Conventional Commit subject only.",
      "- Do not write a body.",
    ];
  }
  if (detailLevel === "detailed") {
    return [
      "- After the subject line, add one blank line and a detailed body.",
      "- Write the body as bullet points, one bullet per line, each starting with '- '.",
      "- Cover what changed, where, and why; mention user-visible behavior changes.",
    ];
  }
  return [];
}

function resolveCommitMessageLanguage(locale?: Locale): "Chinese" | "English" {
  const candidate = locale ?? readRuntimeLocale();
  return candidate?.toLowerCase().startsWith("zh") ? "Chinese" : "English";
}

function readRuntimeLocale(): string | undefined {
  try {
    // 系统默认语言没有从 UI 显式传入时，服务层只能读取当前运行时的 Intl locale。
    // 这里仍只接受 zh 为中文，其它未知或读取失败都按英文处理，避免误生成第三种语言。
    return Intl.DateTimeFormat().resolvedOptions().locale;
  } catch {
    return undefined;
  }
}

function validateGeneratedGitCommitMessage(
  rawMessage: string,
  detailLevel?: CommitMessageDetailLevel,
): { ok: true; message: string } | { ok: false; reason: "empty" | "invalid"; preview?: string } {
  let candidate = stripGeneratedCommitMessageDecorations(rawMessage).trim();
  if (detailLevel === "concise") {
    // 精简档只保留第一行：模型多产出的 body 直接截掉（确定性收敛，不做失败回退）。
    candidate = (candidate.split(/\r?\n/, 1)[0] ?? "").trim();
  }
  const maxChars =
    detailLevel === "detailed" ? MAX_COMMIT_MESSAGE_CHARS_DETAILED : MAX_COMMIT_MESSAGE_CHARS;
  const message = candidate.slice(0, maxChars).trim();
  if (!message) {
    return { ok: false, reason: "empty" };
  }

  const subject = message.split(/\r?\n/, 1)[0]?.trim() ?? "";
  if (!CONVENTIONAL_COMMIT_RE.test(subject)) {
    return { ok: false, reason: "invalid", preview: subject || message.slice(0, 120) };
  }
  return { ok: true, message };
}

function buildDiffSummary(diffs: readonly GitDiffResult[]): string {
  let totalChars = 0;
  const chunks: string[] = [];
  for (const diff of diffs.slice(0, MAX_DIFF_FILES)) {
    const header = `--- ${diff.path}`;
    const body = diff.patch?.trim() || diff.summary?.trim() || "(diff unavailable)";
    const remainingChars = MAX_DIFF_CHARS - totalChars;
    if (remainingChars <= 0) {
      break;
    }
    const clippedBody = clipText(
      body,
      Math.min(MAX_DIFF_CHARS_PER_FILE, remainingChars),
      "...diff truncated...",
    );
    const chunk = `${header}\n${clippedBody}`;
    chunks.push(chunk);
    totalChars += chunk.length;
  }
  return chunks.join("\n\n");
}

function buildConversationContextSummary(
  context: GitCommitMessageConversationContext | undefined,
): string {
  const messages = context?.messages ?? [];
  if (messages.length === 0) {
    return "";
  }

  const chunks: string[] = [];
  let totalChars = 0;
  const omittedMessageCount =
    (context?.omittedMessageCount ?? 0) +
    Math.max(0, messages.length - MAX_CONVERSATION_CONTEXT_MESSAGES);
  if (omittedMessageCount > 0) {
    chunks.push(`- ${omittedMessageCount} earlier messages omitted`);
  }

  for (const message of messages.slice(-MAX_CONVERSATION_CONTEXT_MESSAGES)) {
    const content = normalizeConversationContextText(message.content);
    if (!content) {
      continue;
    }

    const role = message.role === "assistant" ? "Assistant" : "User";
    const clippedContent = clipText(
      content,
      MAX_CONVERSATION_CONTEXT_CHARS_PER_MESSAGE,
      "...message truncated...",
    );
    const nextChunk = `${role}: ${clippedContent}`;
    const remainingChars = MAX_CONVERSATION_CONTEXT_CHARS - totalChars;
    if (remainingChars <= 0) {
      break;
    }

    const clippedChunk = clipText(nextChunk, remainingChars, "...conversation truncated...");
    chunks.push(clippedChunk);
    totalChars += clippedChunk.length + 1;
  }

  return chunks.join("\n");
}

function normalizeConversationContextText(value: string): string {
  return value
    .replace(/\r\n?/gu, "\n")
    .replace(/[ \t]+\n/gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

function clipText(value: string, maxChars: number, marker: string): string {
  if (value.length <= maxChars) {
    return value;
  }
  return `${value.slice(0, Math.max(0, maxChars - marker.length - 1)).trimEnd()}\n${marker}`;
}

function stripGeneratedCommitMessageDecorations(value: string): string {
  const trimmed = value.trim();
  const fenced = /^```(?:[a-zA-Z0-9_-]+)?\s*([\s\S]*?)\s*```$/.exec(trimmed);
  const withoutFence = fenced?.[1] ?? trimmed;
  const withoutPrefix = withoutFence.replace(/^commit message:\s*/i, "").trim();
  if (
    (withoutPrefix.startsWith('"') && withoutPrefix.endsWith('"')) ||
    (withoutPrefix.startsWith("'") && withoutPrefix.endsWith("'"))
  ) {
    return withoutPrefix.slice(1, -1);
  }
  return withoutPrefix;
}

function normalizeModelText(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error("模型响应缺少文本内容。");
  }
  return value.trim();
}
