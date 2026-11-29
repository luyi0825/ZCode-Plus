# pull-request

PR / MR 远端协作（评审菜单）的远端访问层：把 gh / glab CLI 的差异收敛在 provider 实现，
对上暴露一个不感知平台的服务契约（docs/git/code-review-menu-design.md §6.1、D1、D4）。

不变量：

- 凭据不过本模块：只 spawn `gh` / `glab` 并解析输出，不读环境 Token、不自行发 HTTP。
- 平台差异不出本模块：GitHub / GitLab 的命令与字段差异只存在于 provider 实现。
- CLI 不可用是显式结果：`getProviderState` 返回 available=false + reason，不静默失败（D1）；探测按目标实例
  hostname 限定（`--hostname` + host env），多 host 并存时按 identity 选对登录态，不被其它实例的未登录条目污染。
- 本地工作区的 host env 与远程仓库身份同规则：推送远程指向自建实例（非 github.com / gitlab.com）时，
  该工作区的全部 provider 调用（探测、列表、当前分支 PR）都注入 `GITLAB_HOST` / `GH_HOST`，不查错实例。
- files 快照按 PR headSha 缓存失效（§7）：head 变了必须重拉，行级锚点校验依据不能沿用旧快照。
- 当前分支无关联 PR 是常态：`getCurrentPullRequest` 返回 null，不抛错（CR-07）。

与其它模块的交集：

- git（services 根）：经 `GitCommandProvider` 按推送远程回退链（分支上游 → `remote.pushDefault`
  → `origin` → 唯一远程）执行 `git remote get-url <remote>` 推断平台与 owner/repo，以及拿当前
  分支名；不做任何 git 写操作。仅识别 GitHub / GitLab 平台，其它托管按无远程处理。
- shared：事实模型与请求/响应形状（`PullRequestRef` / `CommentAnchor` / `PullRequestFileSnapshot` 等）。
- 行级落位校验（目标行是否可锚定、commit 是否一致）不在本模块：本模块提供快照与 `anchorableLines`
  纯解析，校验由评审编排层执行（§6.6）。
