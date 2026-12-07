# 项目（仓库）分类设计

> 状态：草案（2026-11-28），待评审后进入实现。
> 关联文档：[2026-10-24-project-management.md](../superpowers/specs/2026-10-24-project-management.md)、[2026-09-09-virtual-project-design.md](../superpowers/specs/2026-09-09-virtual-project-design.md)、[Git 评审菜单与远端协作设计](./code-review-menu-design.md)。
> 配套 UI 稿：[git-menu-ui-mockup.html](./git-menu-ui-mockup.html)。

## 1. 背景

项目多了以后侧栏会变成一个平铺长列表。用户真正想要的是「按业务线 / 客户 / 仓库类型分组看项目」。

现状核对（2026-11-28 源码核实）：

- 全仓**不存在**项目级的 tag / group / collection / folder 概念。
- 最接近的三个既有概念，各自语义都不同，不能直接复用：
  - `pinned`（项目级与任务级各一份）：置顶，不是分类。
  - 任务组 `TaskGroup`（`packages/ui/src/task-groups/contract.ts:4-23`）：**任务级**手动分组，成员键为 `workspaceKey + taskId`。
  - 插件商店的 `groupItemsByCategory`（`packages/ui/src/settings/PluginStoreListView.tsx:98-99`）：按**市场元数据**分类折叠，不是用户自定义。
- 侧栏视图枚举只有 `projects | grouped | timeline | unread`（`packages/ui/src/project-sidebar/contract.ts:79`），其中 `grouped` 已被任务组占用。

所以「仓库分类」是一条**新能力**，不是接续既有实现。

## 2. 目标与非目标

### 2.1 目标

- 用户可以自建分类（名称 + 颜色 + 顺序），把项目放进分类。
- 侧栏按分类折叠展示，折叠状态与排序可持久化。
- 设置 →「项目管理」可以查看、批量分配、管理分类。
- 本地项目与远程项目都能分类，行为一致。

### 2.2 非目标（v1）

- 不做多标签（一个项目只能属于一个分类）。理由：侧栏分组需要互斥且有序；多标签会把「分组」变成「过滤」，是另一套交互。
- 不做分类的层级嵌套、不做跨设备同步分类。
- 不改任务组（`TaskGroup`）语义，不把分类下沉到任务。

## 3. 关键决策

### D1 · 分类是「本机组织态」，存本地库，不进远端

项目权威数据在所属 Host；本地项目归本机 Host，远程项目的权威在远端（`docs/superpowers/specs/2026-09-09-virtual-project-design.md:366`）。

分类的语义是**本机视图**，与既有先例一致：「移除项目只从本机移除，远端项目与其其他客户端不受影响」（2026-10-24 spec 的移除裁决）。

因此：

- 分类定义与成员关系都存在本机库 `~/.zcode/v2/tasks-index.sqlite`。
- 远程项目的分类**不同步到远端**，也不会出现在远端设备上。
- 分类不写入 `projects` 表（那是权威行），只存本地映射。
- **v1 明确不做跨设备同步**：分类是纯本机状态，多设备用户各自一套分类。这一点要在发版说明里讲清楚，不承诺跨设备一致。

### D2 · 用独立成员表，不用 `projects.category_id` 列

远程项目在本机没有 `projects` 行（只有 `remote_project_entries` 缓存行）。若用列，远程项目就没地方存分类。独立成员表按 `(host_id, project_id)` 存，可以统一覆盖本地项目与远程入口：

```sql
CREATE TABLE project_categories (
  category_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  color TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE project_category_members (
  host_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  category_id TEXT NOT NULL REFERENCES project_categories(category_id) ON DELETE CASCADE,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (host_id, project_id)
);
```

`PRIMARY KEY (host_id, project_id)` 编码了「单分类」约束；将来放开多标签只需去掉 `project_id` 参与主键。

**分类挂在项目上，不挂在仓库上**：一个项目的多个 roots 可以分属**不同的 git 仓库**（也可能其中有根本不是仓库的目录）。分类仍然只描述「这个项目属于哪一组」，不感知项目底下有几个仓库、分别是什么——这是分类与「按项目 CR 时的仓库解析」（见 [code-review-menu-design.md](./code-review-menu-design.md) §5.1）刻意分开的两层：分类是组织态，仓库解析是评审作用域，二者互不依赖。

迁移纪律：新增表走 `packages/services/src/project-storage/index.ts:43-70` 的 `sqliteMigrations` 顺序 id；`schema.baseline.sql` 同步更新；`pnpm db:schema:check` / `db:schema:update` 作为门禁。**不改** `projects` 表的主键与唯一索引 `(host_id, name) WHERE deleted = 0`（`packages/services/src/project-storage/schema.ts:16`）。

### D3 · 侧栏不新增视图值，分类作为 projects 视图内的分组维度

现有 `ProjectSidebarView` 的 `grouped` 已被任务组占用，再加一个 `byCategory` 会让「按分类看项目」和「按任务组看任务」在同一个下拉里语义打架。

方案：**projects 视图内部按分类折叠**，不新增视图值。

分组规则（自上而下）：

1. 置顶项目仍固定在最上方，跨分类展示（置顶是跨分类的快捷方式，不参与分组）。
2. 其余项目按分类折叠分组，组顺序按 `project_categories.position`。
3. 「未分类」是隐式分组，固定排在最后（不占用 position）。
4. 组内项目按 `projects.position` 排序。
5. 分类被清空（成员为 0）时不渲染该组；分类折叠状态存 `zcode-project-sidebar-preferences`（与既有 order / view / expanded 同处），键用分类 id。

### D4 · 删除分类是软操作，成员回落「未分类」

删除分类时 `project_category_members` 随外键级联删除，成员自动回到「未分类」。不弹二次确认「是否要迁移成员」——v1 不提供迁移，避免多一步操作面。

## 4. 数据模型

```ts
// packages/services/src/project-storage/repository-contract.ts（新增）
export interface ProjectCategory {
  id: string;
  name: string;
  position: number;
  color: string | null;   // 与任务组同一套 7 色板
}

export interface ProjectCategoryMember {
  hostId: string;
  projectId: string;
  categoryId: string;
}
```

对外投影（供侧栏与设置页消费）：

```ts
export interface ProjectCategoryTree {
  categories: ProjectCategory[];
  members: ProjectCategoryMember[];   // 本机可见的项目全集
  unclassified: { hostId: string; projectId: string }[];
}
```

服务侧新增到 `IProjectService`：

```ts
listCategories(params: { hostId: string }): Promise<ProjectCategory[]>;
createCategory(params: { name: string; color?: string }): Promise<ProjectCategory>;
updateCategory(params: { id: string; name?: string; color?: string; position?: number }): Promise<ProjectCategory>;
deleteCategory(params: { id: string }): Promise<void>;
reorderCategories(params: { orderedIds: string[] }): Promise<void>;
assignCategory(params: {
  members: { hostId: string; projectId: string }[];
  categoryId: string | null;         // null = 移出分类
}): Promise<void>;
```

`assignCategory` 必须是批量且幂等：一次事务写入，重复调用结果相同。

## 5. UI 落点

### 5.1 侧栏（`packages/ui/src/project-sidebar/`）

- `ProjectDirectoryProvider` 增加 `categoryTree` 与 `groupedProjects` 投影，由 `ProjectDirectoryProvider.tsx:37-40` 现有的「置顶优先」排序扩展而来。
- 分类分组头：折叠箭头 + 分类名 + 计数 + 颜色点；右侧「⋯」菜单（新建分类 / 重命名 / 改颜色 / 删除 / 排序）。
- 分类分组头支持拖拽排序（复用现有项目拖拽排序的交互模式，但落到 `project_categories.position`）。
- 项目行 hover 出现「分类」快捷操作，可直接改分类。
- 侧栏顶部（搜索框旁）提供「按分类分组」开关，默认开。

### 5.2 设置 →「项目管理」（`packages/ui/src/project-sidebar/ProjectManagement.tsx`）

- 列表新增「分类」列，显示分类名与颜色点；未分类显示弱化文案。
- 行「更多」菜单新增「移动到分类…」（子菜单列出分类 + 新建分类）。
- 多选后底部操作栏新增「分配分类」。
- 页面顶部新增「管理分类…」入口：新建、重命名、改色、删除、拖拽排序。

### 5.3 项目编辑器（`packages/ui/src/project-sidebar/ProjectEditor.tsx:92-110`）

- 在现有字段（名称 / 目录 / 主目录 / 目标设备）后新增「分类」单选下拉。
- 与其余字段一致：草稿只在编辑期间存在，保存时随 `saveProject` 一起提交分类成员关系。

### 5.4 移动端

手机远控侧栏（`web-remote-replayable`）沿用同一投影，但：
- 分组头默认全部折叠，只显示「置顶 + 未分类 + 有会话的分类」。
- 不支持拖拽排序（触屏），分类排序在桌面端调整。

### 5.5 与外部评审工作区的衔接

代码评审功能会产生一类新的一等公民：**评审工作区**——为了评审别人的仓库而克隆下来的临时目录，它不是项目（`project_id` 为空），但随时可能转正。

- **一键转正**：评审面板上提供「保存为项目」，落地表单直接复用 `ProjectEditor`，因此可以在同一个表单里选分类，不必先建项目再回来补分类。
- **转正后的归属**：保存为项目时归本机 Host（`host_id = local`），与既有本地项目一致；原评审工作区目录成为该项目的 root。
- **未转正的清理**：评审工作区要能被识别为「疑似不再使用」，并入设置 →「项目管理」的批量移除流程（见 2026-10-24 spec 的候选判定），移除时可选择是否一并删除克隆目录。
- **分类不阻塞**：评审工作区在转正前没有分类，转正后按转正时选的分类归位。

## 6. 状态所有权

| 数据 | 权威所有者 |
| --- | --- |
| 分类定义与成员关系 | 本机 Host（本地库） |
| 项目本身（名称 / 目录 / 置顶 / 归档） | 所属 Host（远程项目在远端） |
| 侧栏分组渲染与折叠状态 | Renderer 投影 + 本地偏好存储 |

远程项目在本机的分类只影响本机侧栏与项目管理页，不写回远端，也不影响远端设备上的同一项目。

## 7. 验收场景

| ID | 场景 | 断言 |
| --- | --- | --- |
| CAT-01 | 新建分类 | 分类出现在设置 → 项目管理 的分类列表与侧栏分组头 |
| CAT-02 | 分配分类 | 项目从「未分类」移入目标分类组，刷新后保持 |
| CAT-03 | 单分类约束 | 对同一项目二次分配分类，旧成员关系被覆盖，不产生重复行 |
| CAT-04 | 删除分类 | 分类消失，成员回到「未分类」，项目本身不受影响 |
| CAT-05 | 置顶项目 | 置顶项目始终在分类分组之上，不被分类吞掉 |
| CAT-06 | 空分类 | 成员为 0 的分类不渲染分组头 |
| CAT-07 | 远程项目分类 | 给远程项目分类后，本机侧栏与设置页可见；远端设备不受影响 |
| CAT-08 | 折叠状态持久化 | 折叠某分类后重启应用，折叠状态保持 |
| CAT-09 | 批量分配 | 多选项目一次分配到同一分类，结果一致且无部分写入 |
| CAT-10 | 分类与任务组互不干扰 | 任务组视图行为不变；分类不改变任务的分组归属 |
| CAT-11 | 评审工作区转正 | 评审工作区保存为项目后进入对应分类组，且不再出现在「疑似不再使用」候选里 |
| CAT-12 | 评审工作区清理 | 未转正的评审工作区在批量移除流程里可被识别并移除，移除不误伤已转正项目 |

## 8. 风险与未决问题

### 风险

- **与任务组概念混淆**：两者都在侧栏出现、都叫「分组」。缓解：UI 文案区分（分类 vs 任务组），且分类只作用于项目视图。
- **远程项目分类的预期落差**：用户可能期望在远端设备上也看到分类。v1 明确不同步，若用户反馈强，再考虑同步（届时需要把分类纳入远端项目契约）。

### 未决问题

1. **分类是否要跟随账号跨设备同步？** v1 明确不做（见 D1）。若后续要做，需要把分类从「本机组织态」升级为「账号级组织态」，届时分类表要从本机库迁到账号数据，迁移成本不低，越早定越好。
2. **分类是否只允许本机自定义，还是允许内置预设**（如「工作 / 个人 / 开源」）？预设能降低首次使用门槛，但会引入合并与重名的规则。
3. **是否允许一个项目同时属于「工作」和「客户 A」两个分类？** 这是 v1 单分类约束最容易被挑战的点，越早定越好。
