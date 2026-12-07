/**
 * acp-composer-model 对外契约：新任务草稿「ACP 模型选择」入口 props（docs/acp-agent-backend.md §15.5）。
 * 模型清单探测与启动配置归 Host（IZCodeAgentService.listAcpAgentModels），本模块只读清单、只选 modelId，
 * 不持有第二份模型事实，renderer 不接触 command/args/env。
 */
type ComposerConfigPicker = import("@/v4/composer/configPickerState.js").V4ComposerConfigPicker;

export interface AcpModelService {
  listAcpAgentModels?: (params: {
    workspacePath: string;
    workspaceIdentity?: string;
    agentBackendId: string;
  }) => Promise<import("@zcode/shared").ZCodeAcpProbeModelsResult>;
}

export interface V4ComposerAcpModelSelectProps {
  /** 当前草稿工作区路径；模型探测需要工作区 cwd。 */
  workspacePath: string;
  /** 远程工作区身份；用于把探测路由到正确的 Host attachment。 */
  workspaceIdentity?: string;
  /** 草稿选中的 ACP 后端 id（内置或用户注册）；探测按此后端进行。 */
  agentBackendId: string;
  /** 草稿选中的模型 id；undefined 表示「Agent 默认模型」（不携带 modelId）。 */
  agentBackendModelId: string | undefined;
  disabled: boolean;
  agentService?: AcpModelService;
  /** composer 配置选择器互斥态；本入口复用 "model" 槽位。 */
  activeConfigPicker: ComposerConfigPicker | null;
  onConfigPickerOpenChange: (picker: ComposerConfigPicker, open: boolean) => void;
  /** 选择只写草稿 agentBackendModelId；undefined 还原为 Agent 默认模型。 */
  onSelectAgentBackendModel: (agentBackendModelId: string | undefined) => void;
  /**
   * 是否提供「Agent 默认模型」项（docs/acp-agent-backend.md §16.4）：缺省 true = 草稿语义；
   * 会话态传 false——ACP 无 unset 语义，会话内只能在具体模型间切换。
   */
  allowDefault?: boolean;
}

/**
 * ACP 思考程度选择（docs/acp-agent-backend.md §18/§19）：thought_level configOption 优先
 * （Kimi off/on/max）；无该 option 的登记 agent 用启动 effort 取值（Qoder）。
 * 草稿写草稿字段，会话态经 switchModelConfig.agentBackendThoughtLevel 提交。
 */
export interface V4ComposerAcpThoughtSelectProps {
  thoughtOptions: readonly { value: string; name: string }[];
  effortLevels: readonly string[];
  currentValue: string | undefined;
  disabled: boolean;
  activeConfigPicker: ComposerConfigPicker | null;
  onConfigPickerOpenChange: (picker: ComposerConfigPicker, open: boolean) => void;
  onSelect: (value: string) => void;
}
