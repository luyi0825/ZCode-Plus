// facade 全链路测试用外部 ACP agent（plain JS，stdio ndJSON）。
// prompt 流程：文本 chunk → tool_call(pending) → requestPermission → 按裁决 completed/failed
// → 收尾 chunk → end_turn。loadSession 回放一条历史 chunk（facade 应丢弃，验证去重）。
// ACP_TEST_MODELS=1 时暴露模型清单（model-a/model-b）并实现 session/set_model；
// prompt 回显附带当前模型，供创建期模型选择与 resume 重设断言。
import { AgentSideConnection, ndJsonStream } from "@agentclientprotocol/sdk";
import { Writable, Readable } from "node:stream";

const PROTOCOL_VERSION = 1;
const MODELS_ENABLED = process.env.ACP_TEST_MODELS === "1";
const NO_THOUGHT = process.env.ACP_TEST_NO_THOUGHT === "1";
const REQUIRED_MCP = process.env.ACP_TEST_REQUIRE_MCP;
const FORBID_MCP = process.env.ACP_TEST_FORBID_MCP === "1";
const INIT_DELAY_MS = Number(process.env.ACP_TEST_INIT_DELAY_MS ?? 0);
const AVAILABLE_MODELS = [
  { modelId: "model-a", name: "Model A" },
  { modelId: "model-b", name: "Model B", description: "Second model" },
];
const sessionModels = new Map();
const sessionThought = new Map();
const sessionMode = new Map();
let conn;
let sessionCounter = 0;

function modelsState(sessionId) {
  return {
    availableModels: AVAILABLE_MODELS,
    currentModelId: sessionModels.get(sessionId) ?? "model-a",
  };
}

// configOptions 链路回归（§18）：thought_level / mode 选择器 + 当前值回显。
function configOptionsState(sessionId) {
  const options = [
    {
      type: "select",
      id: "mode",
      name: "Mode",
      category: "mode",
      currentValue: sessionMode.get(sessionId) ?? "default",
      options: [
        { value: "default", name: "Default" },
        { value: "plan", name: "Plan" },
        { value: "auto", name: "Auto" },
        { value: "yolo", name: "YOLO" },
      ],
    },
  ];
  if (!NO_THOUGHT) {
    options.unshift({
      type: "select",
      id: "thinking",
      name: "Thinking",
      category: "thought_level",
      currentValue: sessionThought.get(sessionId) ?? "off",
      options: [
        { value: "off", name: "Thinking Off" },
        { value: "on", name: "Thinking On" },
        { value: "max", name: "Thinking Max" },
      ],
    });
  }
  return options;
}

function modesState(sessionId) {
  return {
    availableModes: [
      { id: "default", name: "Default" },
      { id: "plan", name: "Plan" },
      { id: "auto", name: "Auto" },
      { id: "yolo", name: "YOLO" },
    ],
    currentModeId: sessionMode.get(sessionId) ?? "default",
  };
}

function assertMcpServers(params) {
  const names = (params.mcpServers ?? []).map((server) => server.name);
  if (REQUIRED_MCP && !names.includes(REQUIRED_MCP)) {
    throw new Error(`Missing required MCP server: ${REQUIRED_MCP}`);
  }
  if (FORBID_MCP && names.length > 0) throw new Error("ACP child must not receive MCP servers");
}

conn = new AgentSideConnection(
  () => ({
    async initialize() {
      if (INIT_DELAY_MS > 0) {
        await new Promise((resolve) => setTimeout(resolve, INIT_DELAY_MS));
      }
      return {
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: { loadSession: true },
        agentInfo: { name: "acp-test-agent", version: "0.0.0" },
      };
    },
    async newSession(params) {
      assertMcpServers(params);
      sessionCounter += 1;
      // pid 前缀保证多进程（共存测试）外部 id 不碰撞，同真实 agent 行为。
      const sessionId = `acp-test-${process.pid}-${sessionCounter}`;
      sessionModels.set(sessionId, "model-a");
      return {
        sessionId,
        ...(MODELS_ENABLED ? { models: modelsState(sessionId) } : {}),
        configOptions: configOptionsState(sessionId),
        modes: modesState(sessionId),
      };
    },
    async loadSession(params) {
      assertMcpServers(params);
      // 历史回放：facade 在 replaying 期间必须丢弃，不得产生重复投影行。
      await conn.sessionUpdate({
        sessionId: params.sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "REPLAYED_HISTORY" },
        },
      });
      return {
        ...(MODELS_ENABLED ? { models: modelsState(params.sessionId) } : {}),
        configOptions: configOptionsState(params.sessionId),
        modes: modesState(params.sessionId),
      };
    },
    async unstable_setSessionModel(params) {
      sessionModels.set(params.sessionId, params.modelId);
      return {};
    },
    async setSessionConfigOption(params) {
      if (params.configId === "thinking") sessionThought.set(params.sessionId, params.value);
      if (params.configId === "mode") sessionMode.set(params.sessionId, params.value);
      await conn.sessionUpdate({
        sessionId: params.sessionId,
        update: {
          sessionUpdate: "config_option_update",
          configOptions: configOptionsState(params.sessionId),
        },
      });
      return {};
    },
    async setSessionMode(params) {
      sessionMode.set(params.sessionId, params.modeId);
      await conn.sessionUpdate({
        sessionId: params.sessionId,
        update: { sessionUpdate: "current_mode_update", currentModeId: params.modeId },
      });
      return {};
    },
    async prompt(params) {
      const text = params.prompt
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join("\n");
      const suffix = MODELS_ENABLED
        ? ` [model=${sessionModels.get(params.sessionId) ?? "model-a"}]`
        : "";
      await conn.sessionUpdate({
        sessionId: params.sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: `echo: ${text}${suffix}` },
        },
      });
      await conn.sessionUpdate({
        sessionId: params.sessionId,
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "tc-1",
          title: "Bash",
          status: "pending",
          kind: "execute",
          rawInput: { command: "ls" },
        },
      });
      const permission = await conn.requestPermission({
        sessionId: params.sessionId,
        toolCall: { toolCallId: "tc-1", title: "Bash" },
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "reject", name: "Reject", kind: "reject_once" },
        ],
      });
      const allowed =
        permission.outcome.outcome === "selected" && permission.outcome.optionId === "allow";
      await conn.sessionUpdate({
        sessionId: params.sessionId,
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "tc-1",
          status: allowed ? "completed" : "failed",
          rawOutput: allowed ? "file-a\nfile-b" : "permission denied",
        },
      });
      // 文件变更摘要回归（§17）：Edit 入参带 old_string/new_string 片段。
      if (text.includes("编辑文件")) {
        await conn.sessionUpdate({
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tc-edit",
            title: "Edit notes.md",
            status: "pending",
            kind: "edit",
            rawInput: { file_path: "notes.md", old_string: "a\nb", new_string: "a\nB\nc" },
          },
        });
        await conn.sessionUpdate({
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "tc-edit",
            status: "completed",
            rawOutput: "ok",
          },
        });
      }
      if (text.includes("编辑失败")) {
        await conn.sessionUpdate({
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tc-edit-failed",
            title: "Edit notes.md",
            status: "pending",
            kind: "edit",
            rawInput: { file_path: "notes.md", old_string: "a", new_string: "b" },
          },
        });
        await conn.sessionUpdate({
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "tc-edit-failed",
            status: "failed",
            rawOutput: "permission denied",
          },
        });
      }
      await conn.sessionUpdate({
        sessionId: params.sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: " done" },
        },
      });
      return { stopReason: "end_turn" };
    },
    async cancel() {},
    async authenticate() {
      return {};
    },
  }),
  ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)),
);