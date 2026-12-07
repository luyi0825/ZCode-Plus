// 一次性 ACP 文本生成（docs/git/commit-message-generation-config.md §3）：workspace 级、
// 不建 ZCode 会话。与 probe.ts 同构：spawn → initialize → newSession → prompt → close。
// 模型/思考在一次性会话内应用，语义与 session-runtime/backend-config 对齐：
// effort flag 型 agent（§19）initialize 后带 flag 重 spawn；thought_level configOption（§18）
// 走 set_config_option；modelId 不在清单 → 可读错误（不静默回落，§15.4 create 口径）。
// 不 advertise fs/terminal 能力、权限一律 cancelled：一次性生成不驱动文件修改。
import {
  createAcpClient,
  normalizeAcpConfigOptions,
  type AcpConnection,
} from "@zcode/adapters/acp";
import { ACP_REASONING_EFFORT_FLAGS } from "@zcode/shared";

export interface AcpGenerateTextParams {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd: string;
  modelId?: string;
  thoughtLevel?: string;
  prompt: string;
  querySource: string;
}

export interface AcpGenerateTextResult {
  text: string;
}

// 详略档位 detailed 的 body 生成明显慢于探测（probe 90s），放宽到 180s。
const GENERATE_TIMEOUT_MS = 180_000;

function createGenerateConnection(
  params: AcpGenerateTextParams,
  args: string[] | undefined,
  collected: { text: string },
): AcpConnection {
  return createAcpClient(
    {
      command: params.command,
      ...(args ? { args } : {}),
      ...(params.env ? { env: params.env } : {}),
      cwd: params.cwd,
    },
    {
      onEvent: (event) => {
        // 只收集可见回复文本；思考/工具调用等其余事件丢弃（一次性生成不看中间过程）。
        if (event.kind === "agent_message_chunk") {
          collected.text += event.text;
        }
      },
      onRequestPermission: async () => ({ outcome: "cancelled" }),
    },
  );
}

/** 模型清单与 currentModelId：models 响应优先，Kimi 等回退 configOptions(model)（§18.1）。 */
function readModelState(connection: AcpConnection, session: Awaited<ReturnType<AcpConnection["newSession"]>>): {
  availableModels: { modelId: string }[];
  currentModelId: string | null;
  modelViaConfigOption: boolean;
} {
  const configOptions = normalizeAcpConfigOptions(session.configOptions);
  if (session.models && session.models.availableModels.length > 0) {
    return {
      availableModels: session.models.availableModels.map((model) => ({ modelId: model.modelId })),
      currentModelId: session.models.currentModelId ?? null,
      modelViaConfigOption: false,
    };
  }
  const modelOption = configOptions.find(
    (option) => option.category === "model" && option.type === "select",
  );
  return {
    availableModels: (modelOption?.options ?? []).map((option) => ({ modelId: option.value })),
    currentModelId: typeof modelOption?.currentValue === "string" ? modelOption.currentValue : null,
    modelViaConfigOption: true,
  };
}

async function runGenerate(params: AcpGenerateTextParams, connection: AcpConnection): Promise<void> {
  await connection.initialize();
  const session = await connection.newSession({ cwd: params.cwd, mcpServers: [] });
  const acpSessionId = session.sessionId;
  const configOptions = normalizeAcpConfigOptions(session.configOptions);

  // 思考程度（§18/§19）：effort flag 型已在 spawn args 应用；configOption 型校验选项集后设置。
  const effortFlag = ACP_REASONING_EFFORT_FLAGS[connection.agentInfo?.name ?? ""];
  if (params.thoughtLevel && !effortFlag) {
    const option = configOptions.find(
      (item) => item.category === "thought_level" && item.type === "select",
    );
    if (!option) {
      throw new Error("该 ACP agent 不支持思考程度配置（未暴露 thought_level 也无启动 effort flag）。");
    }
    if (!option.options?.some((entry) => entry.value === params.thoughtLevel)) {
      throw new Error(
        `思考程度「${params.thoughtLevel}」不在外部 ACP agent 的可选清单中，请重新选择。`,
      );
    }
    if (option.currentValue !== params.thoughtLevel) {
      await connection.setSessionConfigOption({
        sessionId: acpSessionId,
        configId: option.id,
        value: params.thoughtLevel,
      });
    }
  }

  // 模型（§15.4 create 口径）：不可用 → 可读错误，不静默回落（用户显式选择）。
  if (params.modelId) {
    const state = readModelState(connection, session);
    const unavailable = state.availableModels.length === 0;
    const unknown =
      !unavailable && !state.availableModels.some((model) => model.modelId === params.modelId);
    if (unavailable || unknown) {
      const detail = unavailable
        ? "外部 ACP agent 未暴露模型清单"
        : `模型「${params.modelId}」不在外部 ACP agent 的可用模型清单中`;
      throw new Error(`${detail}，无法指定该模型，请改用默认模型或重新选择。`);
    }
    if (state.currentModelId !== params.modelId) {
      if (state.modelViaConfigOption) {
        await connection.setSessionConfigOption({
          sessionId: acpSessionId,
          configId: "model",
          value: params.modelId,
        });
      } else {
        await connection.setSessionModel({ sessionId: acpSessionId, modelId: params.modelId });
      }
    }
  }

  const response = await connection.prompt({
    sessionId: acpSessionId,
    prompt: [{ type: "text", text: params.prompt }],
  });
  if (response.stopReason === "cancelled") {
    throw new Error("ACP agent 提前终止了本次生成。");
  }
  if (response.stopReason !== "end_turn") {
    throw new Error(`ACP agent 未能完成生成（stopReason=${response.stopReason}）。`);
  }
}

export async function generateAcpAgentText(
  params: AcpGenerateTextParams,
): Promise<AcpGenerateTextResult> {
  const collected = { text: "" };
  let connection = createGenerateConnection(params, params.args, collected);
  let timer: NodeJS.Timeout | undefined;
  try {
    const run = async () => {
      await connection.initialize();
      // effort flag 依赖 initialize 后的 agentInfo.name 才能判定：需要时带 flag 重 spawn
      // 一次（session-runtime §19 同款，避免为一次性生成建常驻会话）。
      const effortFlag = ACP_REASONING_EFFORT_FLAGS[connection.agentInfo?.name ?? ""];
      if (params.thoughtLevel && effortFlag) {
        if (!effortFlag.levels.includes(params.thoughtLevel)) {
          throw new Error(
            `思考程度「${params.thoughtLevel}」不在合法取值中：${effortFlag.levels.join("/")}。`,
          );
        }
        if (!(params.args ?? []).includes(effortFlag.flag)) {
          const flagged = createGenerateConnection(params, [...(params.args ?? []), effortFlag.flag, params.thoughtLevel], collected);
          await flagged.initialize();
          await connection.close();
          connection = flagged;
        }
      }
      return await runGenerate(params, connection);
    };
    const result = await Promise.race([
      run(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(`ACP 文本生成超时（${GENERATE_TIMEOUT_MS / 1000}s），请确认 agent 命令可用。`),
            ),
          GENERATE_TIMEOUT_MS,
        );
      }),
    ]);
    void result;
    const text = collected.text.trim();
    if (!text) {
      throw new Error("ACP agent 未返回文本内容。");
    }
    return { text };
  } catch (error) {
    throw new Error(
      `ACP 文本生成失败（${params.command}）：${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    if (timer) clearTimeout(timer);
    await connection.close();
  }
}
