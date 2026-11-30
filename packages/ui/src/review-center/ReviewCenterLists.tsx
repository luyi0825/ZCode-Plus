// 审查中心列表与轻弹窗（docs/git/code-review-menu-design.md §3.1）。
// 纯展示组件：仓库卡 / 仓库对象页（本地来源 + MR 列表行内发起）/ 项目目录页 /
// 发布确认与评审链接弹窗。数据与动作全部由页面注入，这里不发请求、不持业务状态。
import { parseReviewUrl } from "@zcode/shared";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { CommitFileAdditions, CommitFileDeletions } from "@/components/ai-elements/commit.js";
import type { PullRequestSummary, ReviewRecord } from "./contract.js";
import { countFindings, isFindingOpen } from "./reviewCenterModel.js";
import type { ReviewRepoGroup } from "./useReviewCenter.js";
import type { ReviewProjectGroup } from "./useProjectRepoGroups.js";

/** 页面级一次性提示条（发起失败 / 配置已保存等结果反馈），关闭由父层清空状态。 */
export function NoticeBar({ message, onClose }: { message: string; onClose: () => void }) {
  return (
    <div className="flex items-center gap-2 flex-none border-b border-border px-4 py-2 text-xs text-foreground-subtle">
      <span className="min-w-0 flex-1">{message}</span>
      <button
        type="button"
        className="text-foreground-subtlest hover:text-foreground"
        onClick={onClose}
      >
        ✕
      </button>
    </div>
  );
}

/** 仓库卡（左列）：标星 / 编辑 CR / 远程仓库移除。 */
export function RepoCard({
  group,
  selected,
  starred,
  runningCount,
  onStar,
  onSelect,
  onEditConfig,
  onRemoveRepo,
}: {
  group: ReviewRepoGroup;
  selected: boolean;
  starred: boolean;
  /** §7.4 进度可见：归属该仓库卡的运行中评审数（useRunningReviewSessionIds，事件驱动）。 */
  runningCount?: number;
  onStar: () => void;
  onSelect: () => void;
  onEditConfig: () => void;
  onRemoveRepo?: () => void;
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      className={cn(
        "mb-1 cursor-pointer rounded-lg border px-2 py-1.5 text-left",
        selected ? "border-blue-500 bg-selected" : "border-border hover:bg-hover",
      )}
      onClick={onSelect}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") onSelect();
      }}
    >
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          aria-label="标星"
          className={cn(
            "flex-none text-sm",
            starred ? "text-amber-500" : "text-foreground-subtlest",
          )}
          onClick={(event) => {
            event.stopPropagation();
            onStar();
          }}
        >
          {starred ? "★" : "☆"}
        </button>
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
          {group.name}
        </span>
        <span className="flex-none rounded bg-background-secondary px-1.5 text-[10px] text-foreground-subtle">
          {group.kind === "local" ? "本地" : "远程"}
        </span>
        {runningCount ? (
          // §7.4 运行徽章：活动态用蓝色（同选中卡 border-blue-500 的活动色先例），
          // 数字为归属本卡的运行中评审会话数。
          <span className="flex-none rounded bg-background-secondary px-1.5 text-[10px] text-blue-500">
            评审中 {runningCount}
          </span>
        ) : null}
        <button
          type="button"
          className="flex-none rounded border border-border px-1 text-[10px] text-foreground-subtle hover:text-foreground"
          onClick={(event) => {
            event.stopPropagation();
            onEditConfig();
          }}
        >
          编辑 CR
        </button>
        {onRemoveRepo ? (
          <button
            type="button"
            aria-label="移除仓库"
            className="flex-none text-[10px] text-foreground-subtlest hover:text-destructive"
            onClick={(event) => {
              event.stopPropagation();
              onRemoveRepo();
            }}
          >
            ✕
          </button>
        ) : null}
      </div>
      <div className="truncate font-mono text-[10px] text-foreground-subtlest">
        {/* §7.4 合并卡：身份路径在前（hostname/owner/repo），本地磁盘路径保留在后。 */}
        {group.remotePath ? `${group.remotePath} · ` : ""}
        {group.path}
      </div>
      <div className="text-[10px] text-foreground-subtle">
        {group.kind === "local" && group.remotePath ? "已克隆 · " : ""}
        {group.isDirty ? "有本地变更 · " : ""}
        {group.prsLoading
          ? "MR 列表加载中…"
          : group.prError
            ? `MR 列表失败：${group.prError}`
            : group.prsLoaded
              ? `开放 MR ${group.prs.length}`
              : "MR 列表未加载 · 选中加载"}
      </div>
    </div>
  );
}

/** 仓库对象页：本地变更来源入口（仅本地仓库）+ 开放 MR 列表（双徽章 + 行内发起 CR）。 */
export function RepoDetail({
  group,
  mrQuery,
  mrStarOnly,
  starredMrs,
  records,
  runningSessionIds,
  onMrQuery,
  onMrStarOnly,
  onStarMr,
  onOpenMr,
  onStartMr,
  onStartLocal,
  onOpenLocal,
}: {
  group: ReviewRepoGroup;
  mrQuery: string;
  mrStarOnly: boolean;
  starredMrs: Record<string, boolean>;
  records: ReviewRecord[];
  /** §7.4 进度可见：运行中的评审会话 id（MR 行据此显示「评审中」徽章）。 */
  runningSessionIds?: ReadonlySet<string>;
  onMrQuery: (value: string) => void;
  onMrStarOnly: (value: boolean) => void;
  onStarMr: (key: string) => void;
  onOpenMr: (summary: PullRequestSummary) => void;
  onStartMr: (summary: PullRequestSummary) => void;
  onStartLocal: () => void;
  onOpenLocal: () => void;
}) {
  const query = mrQuery.trim().toLowerCase();
  const mrs = [...group.prs]
    .filter(
      (mr) =>
        (!query ||
          mr.title.toLowerCase().includes(query) ||
          String(mr.ref.number).includes(query)) &&
        (!mrStarOnly || starredMrs[`${mr.ref.owner}/${mr.ref.repo}#${mr.ref.number}`]),
    )
    .sort(
      (a, b) =>
        Number(Boolean(starredMrs[`${b.ref.owner}/${b.ref.repo}#${b.ref.number}`])) -
        Number(Boolean(starredMrs[`${a.ref.owner}/${a.ref.repo}#${a.ref.number}`])),
    );

  /** MR 行徽章：已有评审记录时显示未解决问题数（平台侧 Git 评论计数 v1 未缓存，缺省 0）；
   *  运行中 = 该 MR 的任一评审记录会话仍在运行（§7.4 进度可见，事件驱动零轮询）。 */
  const mrCountBadges = (summary: PullRequestSummary) => {
    const related = records.filter(
      (record) =>
        record.target.source.kind === "pull-request" &&
        record.target.source.ref.owner === summary.ref.owner &&
        record.target.source.ref.repo === summary.ref.repo &&
        record.target.source.ref.number === summary.ref.number,
    );
    return {
      cr: related.flatMap((record) => record.findings).filter(isFindingOpen).length,
      reviewed: related.length > 0,
      running: related.some((record) => runningSessionIds?.has(record.sessionId)),
    };
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
      <div className="mb-3 flex items-center gap-2">
        <h2 className="text-sm font-medium text-foreground">{group.name} · 评审对象</h2>
        <span className="rounded-full bg-background-secondary px-2 py-0.5 text-ui-xs text-foreground-subtle">
          {group.kind === "local" ? "本地" : "远程"}
        </span>
        <span className="truncate font-mono text-ui-xs text-foreground-subtlest">{group.path}</span>
      </div>

      {group.kind === "local" ? (
        <div
          className="mb-3 flex cursor-pointer items-center gap-2 rounded-xl border border-border px-3 py-2 hover:bg-hover"
          onClick={onOpenLocal}
          role="button"
          tabIndex={0}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") onOpenLocal();
          }}
        >
          <span className="text-sm font-medium text-foreground">本地未提交变更</span>
          <span className="rounded bg-background-secondary px-1.5 text-ui-xs text-foreground-subtle">
            来源
          </span>
          <span className="min-w-0 flex-1 truncate text-ui-xs text-foreground-subtlest">
            未暂存 diff · 发起 CR → 自己修复，不发表评论（无 MR）
          </span>
          <Button
            type="button"
            size="sm"
            onClick={(event) => {
              event.stopPropagation();
              onStartLocal();
            }}
          >
            发起 CR
          </Button>
        </div>
      ) : null}

      <div className="mb-2 flex items-center gap-2">
        <input
          className="h-8 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-xs text-foreground outline-none"
          placeholder="搜索 MR 标题 / 编号…"
          value={mrQuery}
          onChange={(event) => onMrQuery(event.target.value)}
          aria-label="搜索 MR"
        />
        <label className="flex cursor-pointer items-center gap-1.5 text-ui-xs text-foreground-subtle">
          <input
            type="checkbox"
            className="size-3.5"
            checked={mrStarOnly}
            onChange={(event) => onMrStarOnly(event.target.checked)}
          />
          只看标星
        </label>
      </div>

      {group.prsLoading ? (
        <div className="mb-2 rounded-lg border border-border bg-background-secondary px-3 py-2 text-ui-xs text-foreground-subtle">
          MR 列表加载中（gh / glab 查询中，稍候自动刷新）…
        </div>
      ) : null}
      {group.prError ? (
        <div className="mb-2 rounded-lg border border-border bg-background-secondary px-3 py-2 text-ui-xs text-destructive">
          MR 列表获取失败：{group.prError}
          {group.kind === "remote"
            ? "（请确认 glab 已登录该实例：glab auth login --hostname <host>）"
            : ""}
        </div>
      ) : null}
      {mrs.length === 0 ? (
        <p className="px-2 py-6 text-center text-ui-xs text-foreground-subtle">
          {group.prsLoaded || group.prError ? "无匹配 MR" : "MR 列表未加载，选中仓库即自动加载"}
        </p>
      ) : (
        mrs.map((mr) => {
          const key = `${mr.ref.owner}/${mr.ref.repo}#${mr.ref.number}`;
          const starred = Boolean(starredMrs[key]);
          const badges = mrCountBadges(mr);
          return (
            <div
              key={key}
              role="button"
              tabIndex={0}
              className="mb-1.5 cursor-pointer rounded-xl border border-border px-3 py-2 hover:bg-hover"
              onClick={() => onOpenMr(mr)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") onOpenMr(mr);
              }}
            >
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  aria-label="标星"
                  className={cn(
                    "flex-none text-sm",
                    starred ? "text-amber-500" : "text-foreground-subtlest",
                  )}
                  onClick={(event) => {
                    event.stopPropagation();
                    onStarMr(key);
                  }}
                >
                  {starred ? "★" : "☆"}
                </button>
                <span className="flex-none font-mono text-ui-xs text-foreground-subtle">
                  #{mr.ref.number}
                </span>
                <span className="min-w-0 flex-1 truncate text-ui-base font-medium text-foreground">
                  {mr.title}
                </span>
                {badges.running ? (
                  <span className="flex-none rounded bg-background-secondary px-1.5 text-ui-xs text-blue-500">
                    评审中
                  </span>
                ) : null}
                {badges.reviewed ? (
                  <>
                    <span className="flex-none rounded bg-background-secondary px-1.5 text-ui-xs text-foreground-subtle">
                      Git 评论 0 待解决
                    </span>
                    <span className="flex-none rounded bg-background-secondary px-1.5 text-ui-xs text-foreground-subtle">
                      CR {badges.cr} 待修复
                    </span>
                  </>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  className="flex-none"
                  onClick={(event) => {
                    event.stopPropagation();
                    onStartMr(mr);
                  }}
                >
                  发起 CR
                </Button>
                <span className="flex-none text-ui-xs text-foreground-subtlest">打开 →</span>
              </div>
              <div className="mt-0.5 flex items-center gap-1.5 text-ui-xs text-foreground-subtlest">
                <span className="min-w-0 truncate">
                  {mr.author} · {mr.ref.headBranch} → {mr.ref.baseBranch}
                </span>
                {mr.additions + mr.deletions > 0 ? (
                  // 变更行数（GitHub 列表接口提供）；count 单侧为 0 时对应组件自动隐藏。
                  <>
                    <CommitFileAdditions count={mr.additions} />
                    <CommitFileDeletions count={mr.deletions} />
                  </>
                ) : mr.changedFiles > 0 ? (
                  // GitLab 列表接口不给行数（0 占位）：显示文件数兜底，行数在详情由 patch 统计补全。
                  <span className="flex-none">{mr.changedFiles} 文件</span>
                ) : null}
              </div>
            </div>
          );
        })
      )}
    </div>
  );
}

/** 项目目录页（§3.1 一级直达）：项目问题汇总条 + 目录卡（行内发起 CR + 点卡直达详情）。 */
export function ProjectDetail({
  group,
  records,
  onOpenDir,
  onStartDir,
  onStartJoint,
}: {
  group: ReviewProjectGroup;
  records: ReviewRecord[];
  onOpenDir: (dir: ReviewProjectGroup["dirs"][number]) => void;
  onStartDir: (dir: ReviewProjectGroup["dirs"][number]) => void;
  onStartJoint: () => void;
}) {
  const repoDirs = group.dirs.filter((dir) => dir.isRepository && dir.repoRoot);
  const roots = new Set(repoDirs.map((dir) => dir.repoRoot!));
  const allFindings = records
    .filter((record) =>
      record.target.scope.kind === "repo" ? roots.has(record.target.scope.repoRoot) : false,
    )
    .flatMap((record) => record.findings);
  const counts = countFindings(allFindings);
  const changedCount = repoDirs.filter((dir) => dir.isDirty).length;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
      <div className="mb-3 flex items-center gap-2">
        <h2 className="text-sm font-medium text-foreground">{group.name} · 目录</h2>
        <span className="rounded-full bg-background-secondary px-2 py-0.5 text-ui-xs text-foreground-subtle">
          项目
        </span>
        <span className="text-ui-xs text-foreground-subtlest">
          {repoDirs.length} 个 git 仓库 · 目录对象页与「按仓库」结构一致，非 git 目录少 Git 功能
        </span>
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-border px-3 py-2 text-ui-xs">
        <span className="font-medium text-foreground">项目问题</span>
        <span className="rounded-full bg-background-secondary px-2 py-0.5 text-foreground-subtle">
          待修复 {counts.open}
        </span>
        {counts.fixing > 0 ? (
          <span className="rounded-full bg-background-secondary px-2 py-0.5 text-foreground-subtle">
            修复中 {counts.fixing}
          </span>
        ) : null}
        <span className="rounded-full bg-background-secondary px-2 py-0.5 text-foreground-subtle">
          待确认 {counts.recheck}
        </span>
        <span className="rounded-full bg-background-secondary px-2 py-0.5 text-foreground-subtle">
          已解决 {counts.fixed}
        </span>
        {counts.published > 0 ? (
          <span className="rounded-full bg-background-secondary px-2 py-0.5 text-foreground-subtle">
            已发布 {counts.published}
          </span>
        ) : null}
        {counts.closed > 0 ? (
          <span className="rounded-full bg-background-secondary px-2 py-0.5 text-foreground-subtle">
            已关闭 {counts.closed}
          </span>
        ) : null}
        <span className="text-foreground-subtlest">
          共 {counts.total} · 未解决 {counts.unresolved}
        </span>
      </div>

      {group.dirs.map((dir) => {
        const dirFindings = records
          .filter((record) =>
            record.target.scope.kind === "repo"
              ? record.target.scope.repoRoot === dir.repoRoot
              : false,
          )
          .flatMap((record) => record.findings);
        const dirCounts = countFindings(dirFindings);
        return (
          <div
            key={dir.rootPath}
            role="button"
            tabIndex={0}
            className="mb-1.5 flex cursor-pointer flex-wrap items-center gap-2 rounded-xl border border-border px-3 py-2 hover:bg-hover"
            onClick={() => onOpenDir(dir)}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") onOpenDir(dir);
            }}
          >
            <span className="text-ui-base font-medium text-foreground">{dir.name}</span>
            <span className="rounded bg-background-secondary px-1.5 text-ui-xs text-foreground-subtle">
              {dir.isRepository ? "主工作树" : "非仓库"}
            </span>
            <span className="min-w-0 flex-1 truncate text-ui-xs text-foreground-subtlest">
              {dir.isRepository
                ? `${dir.isDirty ? "有变更 · " : "无变更 · "}问题 ${dirCounts.total}（未解决 ${dirCounts.unresolved} / 已解决 ${dirCounts.fixed}）`
                : "非 git 目录：少 Git 功能（无 CR / MR）"}
            </span>
            {dir.isRepository ? (
              <Button
                type="button"
                size="sm"
                className="flex-none"
                onClick={(event) => {
                  event.stopPropagation();
                  onStartDir(dir);
                }}
              >
                发起 CR
              </Button>
            ) : null}
            <span className="flex-none text-ui-xs text-foreground-subtlest">打开 →</span>
          </div>
        );
      })}

      <div className="mt-3 rounded-xl border border-border/60 bg-background-secondary px-3 py-2 text-ui-xs text-foreground-subtlest">
        项目 = 多个仓库的集合视图：点目录直接进入该目录的评审详情（结构同构）；行内「发起
        CR」弹窗发起。联合 CR 确认后在后台跑，问题按目录归属分散回各目录详情。
      </div>
      <div className="mt-2 flex justify-end">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={changedCount === 0}
          onClick={onStartJoint}
        >
          联合 CR 整个项目（{changedCount} 个有变更仓库）
        </Button>
      </div>
    </div>
  );
}

/** 发布确认弹窗（§8.5 确认后发表，PUB-01 失败保留可重试）。 */
export function PublishConfirmDialog({
  count,
  pending,
  onCancel,
  onConfirm,
}: {
  count: number;
  pending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-10"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-md rounded-2xl border border-border bg-background p-5">
        <h2 className="text-lg font-medium text-foreground">发布评论到 MR</h2>
        <div className="mt-1 text-ui-base text-foreground-subtle">
          将发布 {count} 条评论（PR 级）
        </div>
        <div className="mt-3 rounded-xl border border-border/60 bg-background-secondary p-3 text-ui-xs text-foreground-subtlest">
          你是
          reviewer，把问题发回仓库给别人修。发布失败的内容会保留在本页，可修改后重试（PUB-01）。
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <Button
            type="button"
            variant="secondary"
            size="lg"
            className="h-9 px-4"
            onClick={onCancel}
          >
            取消
          </Button>
          <Button
            type="button"
            size="lg"
            className="h-9 px-4"
            disabled={pending}
            onClick={onConfirm}
          >
            确认发布
          </Button>
        </div>
      </div>
    </div>
  );
}

/** 评审链接弹窗（NAV-02 唯一入口）：MR → 只读评审 / 克隆并评审；仓库 → 加入列表。 */
export function LinkDialog({
  value,
  target,
  onValue,
  onClose,
  onReadonly,
  onClone,
  onAddRepo,
}: {
  value: string;
  target: ReturnType<typeof parseReviewUrl> | null;
  onValue: (value: string) => void;
  onClose: () => void;
  onReadonly: () => void;
  onClone: () => void;
  onAddRepo: () => void;
}) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-10"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-2xl rounded-2xl border border-border bg-background p-5">
        <h2 className="text-lg font-medium text-foreground">评审外部 PR / 仓库</h2>
        <div className="mt-1 text-ui-base text-foreground-subtle">
          别人发来的链接。只读评审不进项目、不克隆、不改代码；要修才克隆。
        </div>
        <input
          className="mt-3 h-10 w-full rounded-lg border border-border bg-background px-3 font-mono text-ui-base text-foreground outline-none"
          placeholder="粘贴 MR / PR / 仓库链接（如 git.n.xiaomi.com/group/project/-/merge_requests/1）"
          value={value}
          autoFocus
          onChange={(event) => onValue(event.target.value)}
          aria-label="PR 或仓库链接"
        />
        {value.trim() && target ? (
          <div className="mt-3 rounded-xl border border-border px-3 py-2.5">
            {target.kind === "invalid" ? (
              <div className="text-ui-base text-destructive">链接无法识别</div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-ui-base text-foreground">
                  {target.owner}/{target.repo}
                  {target.kind === "pull-request" ? ` #${target.number}` : ""}
                </span>
                <span className="rounded-full bg-background-secondary px-2 py-0.5 text-ui-xs text-foreground-subtle">
                  {target.kind === "pull-request"
                    ? target.platform === "gitlab"
                      ? "GitLab MR"
                      : "GitHub PR"
                    : "仓库"}
                </span>
                <span className="flex-1" />
                {target.kind === "pull-request" ? (
                  <>
                    <Button type="button" size="sm" onClick={onReadonly}>
                      只读评审
                    </Button>
                    <Button type="button" variant="outline" size="sm" onClick={onClone}>
                      克隆并评审
                    </Button>
                    <Button type="button" variant="outline" size="sm" onClick={onAddRepo}>
                      所属仓库入列表
                    </Button>
                  </>
                ) : (
                  <Button type="button" size="sm" onClick={onAddRepo}>
                    加入仓库列表
                  </Button>
                )}
              </div>
            )}
          </div>
        ) : null}
        <div className="mt-3 rounded-xl border border-border/60 bg-background-secondary p-3 text-ui-xs text-foreground-subtlest">
          评审记录归到工作台对应对象下（点该对象即加载已有问题状态）；免 clone 评审需要 glab / gh
          已登录对应实例（自建：{"glab auth login --hostname <host>"}）。
        </div>
        <div className="mt-4 flex justify-end">
          <Button
            type="button"
            variant="secondary"
            size="lg"
            className="h-9 px-4"
            onClick={onClose}
          >
            关闭
          </Button>
        </div>
      </div>
    </div>
  );
}
