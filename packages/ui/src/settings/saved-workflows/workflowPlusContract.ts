// 「工作流plus」独立菜单的契约（docs/declarative-workflows.md「独立菜单」）。
// 声明式工作流与原「工作流」中枢隔离：原中枢文件保持 HEAD 原样，声明式编辑落点
// 类型收口在本模块，不再寄生于原 savedWorkflowContract。

/**
 * 声明式编辑器的落点：name 缺席即新建。project 必带 workspaceKey（所属项目）；
 * global 不需要 workspace（载体由 services 层自选本机运行时）。编辑器由页独占渲染，
 * 作用域 / 所属项目在新建时可在编辑器里切换。
 */
export type SavedWorkflowEditTarget =
  | { scope: "project"; workspaceKey: string; name?: string }
  | { scope: "global"; name?: string };