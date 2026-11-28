# pull-request-shared

PR / MR 与代码评审的跨 RPC 数据形状（评审菜单 §5、§6.1）：`PullRequestRef`、`PullRequestSummary`、
`CommentAnchor`、`PullRequestFileSnapshot`、`ReviewFinding`、`ReviewPlan` 及服务请求/响应形状。
contract 层纯类型与纯映射（`reviewSeverityOf` / `parseAnchorableLines` 在 services 侧），无 IO。

不变量：

- 事实模型不引用 UI 包：`ReviewFinding` 不 extends UI 侧 `CodeReviewAnchor`，锚点字段同形、
  渲染时经纯映射投影（D3）；依赖方向是 ui → shared。
- severity 只有一个通道：存储与传输一律用 `priority: 0-3`，`ReviewSeverity` 仅是展示标签，
  映射写死 0→blocker / 1→major / 2→minor / 3→nit。
- 行级锚点不做行号重算：`CommentAnchor` 的行号与平台 `line` / `new_line` 同一坐标系（D4）。

与其它模块的交集：

- 被 services 的 pull-request（provider 实现）与 review（作用域解析）消费；
  UI 侧后续经 `@zcode/shared` barrel 消费，不经本目录直连。
