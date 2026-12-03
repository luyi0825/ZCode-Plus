/**
 * prompt-optimize（UI）对外契约：Composer 只依赖这里的类型、纯函数与 index.ts 导出的 hook / 组件。
 * 见 docs/ui/composer-prompt-optimize.md。
 */
import type { ModelSelection } from "@zcode/shared";
import type { IZCodeAgentService } from "@zcode/services";

/**
 * 设置读取的窄端口：UI 模块不依赖 @zcode/services 的服务实现类型，
 * 调用方传入真实 settingService 即结构兼容。
 */
export interface PromptOptimizationSettingsReader {
  get(): Promise<{ promptOptimizationModelSelection?: ModelSelection }>;
}

export interface PromptOptimizationServices {
  settingService: PromptOptimizationSettingsReader;
}

/**
 * 不可用原因；null 表示可发起请求。空正文时按钮仍可点击，
 * 点击由状态机 toast 提示且不发起请求。文案由组件按原因本地化。
 */
export type PromptOptimizationUnavailableReason =
  | "empty"
  | "structured-context"
  | "disabled"
  | "model-unavailable";

export type PromptOptimizationStatus = "idle" | "loading";

/** 优化请求在 Host 侧的唯一关联 id；UI 生成，取消时回传。 */
export interface PromptOptimizationRequest {
  workspacePath: string;
  workspaceIdentity?: string;
  selection: ModelSelection;
  text: string;
}

/** 会话/草稿正文 provider；读取实时正文，替换走 Composer 的统一写回路径。 */
export interface ComposerPromptOptimizationDraft {
  /** 编辑器实时正文（含未持久化输入）。 */
  getText: () => string;
  /** 用优化结果替换正文；调用方负责 updateText + 草稿持久化。 */
  replaceText: (text: string) => void;
  /** 响应式的「正文非空」信号。 */
  hasText: boolean;
  /** 是否有附件、@mention、代码评论、元素引用等结构化上下文。 */
  hasStructuredContext: boolean;
  /** 当前正文 revision；请求期间变化则放弃回写。 */
  getRevision: () => number;
}

export interface ComposerPromptOptimizationOptions {
  workspacePath: string;
  workspaceIdentity?: string;
  /** 会话/草稿作用域；变化时取消未完成请求并丢弃撤销记录。 */
  scopeKey: string;
  draft: ComposerPromptOptimizationDraft;
  /** 输入框当前模型（草稿或会话）；配置未命中时回退。 */
  currentModelSelection: ModelSelection | null;
  /** 当前上下文服务；用于读取设置里的优化模型（可为空，此时视为未配置）。 */
  services: PromptOptimizationServices | null;
  /** 当前 Registry 视图能否执行该选择；纯函数由调用方注入。 */
  isModelSelectable: (selection: ModelSelection) => boolean;
  agentService:
    | Pick<IZCodeAgentService, "generateWorkspaceText" | "cancelWorkspaceGenerateText">
    | null;
  /** 运行中/停止态等现有门禁。 */
  disabled: boolean;
}

/** Composer 传给展示组件的稳定切片。 */
export interface ComposerPromptOptimization {
  status: PromptOptimizationStatus;
  unavailableReason: PromptOptimizationUnavailableReason | null;
  canUndo: boolean;
  run: () => void;
  cancel: () => void;
  undo: () => void;
}
