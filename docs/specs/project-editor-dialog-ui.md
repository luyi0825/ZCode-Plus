# 创建项目弹窗布局

状态：已实现，2026-10-15。布局经原型确认（选用变体 B，原型保存在 `prototype/project-editor-dialog` 分支，不合入）。

## 1. 范围

| 项目     | 内容                                                                                                                                     |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 组件     | `ProjectEditor`（创建 / 编辑项目表单）、`RemoteProjectList` 内嵌页（添加已有项目）                                                       |
| 变更层   | 只改展示；连接流程、保存链、状态机、props 契约、目录信任确认、目录浏览器都不变                                                           |
| 覆盖入口 | 侧栏项目加号、聊天「在此设备创建项目」；Desktop、Web、手机共享同一组件，不单独做手机布局                                                 |
| 状态来源 | 设备状态点只从 `resolveRemoteConnectionPresentation` 取，组件不自行挑颜色                                                                |
| 相关规格 | [创建前确认信任文件夹](project-creation-folder-confirmation.md)、[远程设备状态展示](../architecture/remote-device-connection-ux-spec.md) |

## 2. 表单布局

字段从上到下：**项目名称 → 设备 → 源文件夹**（2026-10-16 调整）。设备选择与其下方的已有项目入口作为一组，放在名称之后、源文件夹之前；键盘焦点顺序与字段顺序一致。

```
┌ 创建项目 ─────────────────────────────┐
│ 项目名称                                │
│ [ 新项目                             ]  │
│ 设备                                    │
│ [🖥/🗄 名称                 ● 状态  ▾]  │
│ 这台设备上已有项目？ 添加到侧栏 >       │  ← 只在选中远程设备时显示
│ 源文件夹                                │
│ ┌┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┐  │
│ ┆   (📁+)  选择文件夹 / 副文案        ┆  │  ← 零目录时的虚线空态
│ └┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┘  │
│                         [取消] [创建]   │
└─────────────────────────────────────────┘
```

- 三个字段的标签统一用 `text-ui-sm font-medium`。名称是标准 Input，没有前缀图标；placeholder 是保存时的默认名「新项目」。
- 聊天已确认目录（`fixedFolder`）时不显示设备选择，设备名作为只读文字留在名称下方，目录行仍显示完整路径。

## 3. 设备选择

- 继续用 Select 下拉。触发器和每个选项都是「图标 + 名称 + 状态」：此电脑用 `Monitor`，远程设备用 `Server`。不区分 SSH / WSL / Docker。
- 状态靠右显示，用 `resolveRemoteConnectionPresentation({ state })` 的 `dot` 画圆点；连接中用转圈代替圆点。
- 在线只显示圆点，文字只给读屏；其余 4 种状态同时显示圆点和短文字（`project.deviceStatus.*`）。
- 名称过长时截断，状态和选中对勾保持可见。
- 「添加远程设备…」放在末尾，前面有 `Plus` 图标，和设备列表之间用分隔线隔开。

### 3.1 独立 Web 的「此电脑」语义（local 别名，2026-11-20 补）

状态：已实现。触发缺陷：独立 Web（Web 客户端直连 standalone Server，无桌面 Host）在创建项目对话框选「此电脑」保存时报 `project-host-offline`。

- 语义所有者：standalone Server 装配（`createLocalServices` 的 `serviceAuthorityMode === "standalone-server"`）。该模式下项目存储 owner 是远端身份 `remote:server:<sourceServerId>`，而对话框「此电脑」固定发 `hostId: "local"`；此时 `local` 指 **Server 自身**，不是浏览器所在机器。
- 服务规则：`createProjectService` 的 `allowLocalHostAlias` 仅由 standalone-server 装配置 true。置 true 时 `route("local")` 别名到 owner 本地处理（不查远程连接、不抛 `project.host-offline`）；`saveProject` 在别名命中本地时把 `input.hostId` 归一为 `ownerHostId`，满足仓库层 host-immutable 校验。其余 hostId 的路由规则不变。
- 桌面不启用该选项：`local` 仍按本机语义，`route` 与仓库校验行为与修复前完全一致。
- UI 规则（`ProjectCreation` / `ProjectEditor`，2026-11-20 CR 后修订）：
  - `selfHostId` 推导只认 owner 事实且排除已准入远程成员：无 `platform.selectDirectories` 时，取当前 `workspaceIdentity`（server-kind）或当前工作区已有项目的 server-kind `hostId`（覆盖存量 path-keyed、identity 为空的历史工作区），再排除 `directory.hosts` 中已准入者。手机远控附着桌面时当前 workspace 也可能是 server-kind，排除准入成员防止把远端 Server 误判为「自身」而吞掉成员登记。
  - `prepareHost` 对 `hostId === selfHostId` 与 `local` 同样早退（standalone 的远程目录恒不含 Server 自身，走远程解析报 `connection-unavailable`）；入口推导的 `defaultDeviceId === selfHostId` 归一为 `local`，保证有活跃任务时下拉仍选中「此电脑」。
  - `saved()` 的成员登记豁免仅限 `hostId === selfHostId` 且该 host 不在 `admittedHosts`：手机远控下同名 host 是真实远程成员，照常 `addEntry` + `prepend`。
  - 单 root 策略：`selfHostId` 存在时向 `ProjectEditor` 传 `localSingleRoot`，与 `remote` 解耦地执行单 root（addRoots 截断、保存校验、保存按钮禁用）；目录浏览与信任文案仍按本机语义，不整体翻成 remote。
- 已知限制（如实记录，不在本轮兜底）：存量 path-keyed 且当前工作区没有任何项目的空历史工作区，owner 事实缺失，`selfHostId` 仍为 undefined，登记层会报 `remote-project.host-removed`；standalone 当前 workspace 位于已准入远程 Host 时同理。两者待 server-info 的 serverId 透出到组件层后统一收口。
- 已知限制（2026-11-20 晚 CR 复核，潜在边界、真实数据未触发）：owner 仓库若含 legacy 多根数据（`legacySingleRoot`），standalone Web「此电脑」创建会被 `legacyUpgradeRequired` 阻断且按钮禁用（与桌面远程同语义）；「添加已有项目」升级入口目前仅远程设备可见，local 设备无升级入口。不在本轮兜底，待与 local 设备的升级入口设计对齐后收口。
- 不变量：别名不创建第二份项目事实——权威仍唯一落在 owner Host 的项目仓库；别名不改变远程单 root、目录信任确认、登记重试等既有合同；`readTree` 存量 path-keyed 行的寻址不受别名影响。
- 前置依赖：UI 的 `selfHostId` 识别要求独立 Web bootstrap 已拿到 server-kind `workspaceIdentity`，即 Server 握手 `workspaces[].workspaceIdentity` 发布链路（见[Server 远程工作区连接](../remote/server-remote-workspace-connection.md)）。该发布缺失时 Web 把 Server 当 local，别名虽放行服务层保存，UI 登记层仍会报 `remote-project.host-removed`；两层须同时在场才是完整修复。
- 验收：独立 Web 选「此电脑」→ 选源文件夹 → 创建成功，落库 `hostId` 为 owner 身份且侧栏可见；桌面本地/远程创建回归不变；`allowLocalHostAlias` 缺省时 `hostId=local` 对远端 owner 仍报 `project.host-offline`。工程回归：`packages/services/test/projectLocalHostAlias.test.ts`；服务边界 RPC 实测（readDirectory/saveProject/readTree/deleteProject，hostId=local）2026-11-20 通过。对话框 UI 点击路径受登录态限制未实测，如实记录。

## 4. 添加已有项目入口

- 位置：设备选择框正下方，只在选中远程设备、且提供了 `onBrowseExisting` 时显示。
- 形态：一行 `text-ui-sm` 的说明「这台设备上已有项目？」，后面接一个带下划线、`text-brand` 的链接按钮「添加到侧栏 >」。问句说明用途，链接是唯一可点区域。
- 行为不变：点击走 `onBrowseExisting`，设备未在线时先连接再打开列表；设备状态不禁用这个入口。
- 返回后焦点回到这个链接。

## 5. 源文件夹

- 零目录：虚线边框卡片，圆底 `FolderPlus` 图标，主文案「选择文件夹」，副文案「ZCode 可读取和编辑这些文件夹」。
- 远程设备未在线：主文案改为「连接并选择文件夹」，副文案显示「设备当前{状态}，点击后先连接」。
- 有目录：沿用一个带边框的列表；本地项目末行是「添加文件夹」。非主要目录的「设为主要」是 ghost 小按钮，手机上也常显，不做 hover 才显示。

## 6. 已有项目列表页（内嵌）

- 返回按钮在标题左侧：`ArrowLeft` 图标按钮，aria-label 为「返回新建项目」，`data-testid="remote-project-back"` 不变。
- 原来列表底部的「返回新建项目」按钮删除。
- 独立弹窗形态（非内嵌）不变。

## 7. 验证

- UI 单测：`packages/ui/test/projectEditorLayout.test.ts` 覆盖字段顺序、5 种状态的圆点与文字、已有项目提示行、空态文案、返回按钮位置与焦点。
- E2E：`project-device-selection`、`existing-remote-project`、`virtual-project-mobile`、`background-connection` 中受影响的选择器同步更新。2026-10-15 桌面 3 个用例在本地 SSH 容器通过；手机用例未运行。
- 视觉：深浅两种主题、中英文、1440 / 480 窗口宽度，取自桌面 E2E 截图。
- 2026-10-16 字段对调：布局单测 6/6 通过；真实 `ProjectEditor` 浏览器挂载在 390 / 1200px、Zai Light / Dark、中英文共 8 组通过，检查本地与远程布局、已有项目入口随设备移动、Tab 顺序和名称保留。截图与几何数据位于 `packages/desktop/.e2e-artifacts/project-editor-order/`；桌面 SSH 与手机远控 E2E 断言已同步，本轮未重跑完整链路。
