/**
 * pull-request-shared 对外契约：纯数据形状模块（contract 层，无 IO）。
 * 全部类型与映射函数定义在 index.ts（docs/git/code-review-menu-design.md §5、§6.1）。
 * 事实模型不引用 UI 侧 CodeReviewAnchor：依赖方向是 ui → shared（D3）。
 */
export * from "./index.js";
