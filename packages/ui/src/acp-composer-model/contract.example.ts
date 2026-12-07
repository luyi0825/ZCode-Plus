import type { V4ComposerAcpModelSelectProps } from "./contract.js";

/** 草稿选了 ACP 后端、尚未选模型（Agent 默认模型）的渲染示例。 */
export const defaultModelExample: V4ComposerAcpModelSelectProps = {
  workspacePath: "/path/to/workspace",
  agentBackendId: "claude-code",
  agentBackendModelId: undefined,
  disabled: false,
  activeConfigPicker: null,
  onConfigPickerOpenChange: () => {},
  onSelectAgentBackendModel: () => {},
};

/** 草稿已选具体 ACP 模型的渲染示例。 */
export const selectedModelExample: V4ComposerAcpModelSelectProps = {
  ...defaultModelExample,
  agentBackendModelId: "sonnet",
};

/** 会话态 ACP 会话（§16）：无默认回退项，当前值 = 投影生效模型。 */
export const sessionModelExample: V4ComposerAcpModelSelectProps = {
  ...selectedModelExample,
  allowDefault: false,
};
