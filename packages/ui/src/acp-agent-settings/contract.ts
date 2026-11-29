/**
 * acp-agent-settings 对外契约：设置页「ACP 智能体」分区的渲染入口 props。
 * 注册数据的持久化归 Host（IZCodeAgentService 的 ACP CRUD），本模块只做展示与表单交互，
 * 不持有第二份注册事实。
 */
import type { IZCodeAgentService } from "@zcode/services";

export interface AcpAgentsSectionProps {
  /** 当前活动工作区路径；缺省时禁用「测试连接」（模型探测需要工作区 cwd）。 */
  workspacePath?: string | null;
  /** 远程工作区身份；用于把 CRUD 与探测路由到正确的 Host attachment。 */
  workspaceIdentity?: string;
}

/**
 * 本模块组件所需的服务面（默认智能体 §24 与提交消息生成共用同一组方法）：
 * 类型经本 contract 收口（与 git-action-menu 同模式），模块内 ui 层不直接 import @zcode/services。
 */
export type AcpSettingsAgentService = Pick<
  IZCodeAgentService,
  | "getDefaultAcpAgent"
  | "setDefaultAcpAgent"
  | "listCustomAcpAgents"
  | "listAcpAgentDisabledIds"
  | "listAcpAgentModels"
>;

/**
 * ACP agent 版本行（docs/acp-agent-backend.md §20）：与 Host listAcpAgentVersions
 * 返回结构兼容的展示类型；UI 层不跨层 import services 实现，按本模块 contract 消费。
 */
export interface AcpAgentVersionInfo {
  id: string;
  displayName: string;
  installed: boolean;
  localVersion: string | null;
  registryVersion: string | null;
  launchSource: "local" | "registry" | "missing";
  upgradeCommand: { command: string; args: string[] } | null;
  /** 启停开关（§21）：false = 新建会话候选隐藏；已创建会话回显/运行不受影响。 */
  enabled: boolean;
}
