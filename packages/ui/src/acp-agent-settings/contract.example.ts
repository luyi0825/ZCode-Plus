import type { AcpAgentsSectionProps } from "./contract.js";

/** 本地工作区渲染示例：有 workspacePath 时「测试连接」可用。 */
export const localWorkspaceExample: AcpAgentsSectionProps = {
  workspacePath: "/path/to/workspace",
};

/** 无工作区（仅浏览注册列表）示例：「测试连接」禁用。 */
export const noWorkspaceExample: AcpAgentsSectionProps = {};
