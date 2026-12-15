// 会话独立窗口的进程级标记：桌面端把某个会话页弹出成独立系统窗口时，renderer 入口在渲染前
// 调一次 markTaskPopoutWindow()。它是窗口的固有属性（启动后不变），不是响应式状态，
// 所以用模块变量而不是 store；组件渲染时直接读。
let taskPopoutWindow = false;

/** 由桌面 renderer 入口按启动参数调用；重复调用无副作用。 */
export function markTaskPopoutWindow(): void {
  taskPopoutWindow = true;
}

/** 当前窗口是否是「只显示被弹出的会话页」的独立窗口。 */
export function isTaskPopoutWindow(): boolean {
  return taskPopoutWindow;
}
