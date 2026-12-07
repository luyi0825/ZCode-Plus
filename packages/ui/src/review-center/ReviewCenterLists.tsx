// 审查中心列表与轻弹窗（docs/git/code-review-menu-design.md §3.1，v7 三 tab）。
// 纯展示组件：仓库卡 / 仓库对象页（本地来源 + MR 列表行内发起 CR）/
// 发布确认与评审链接弹窗。数据与动作全部由页面注入，这里不发请求、不持业务状态。
import { useEffect, useRef, useState } from "react";
import { ArrowRight, Check, Folder, MoreHorizontal, Settings2, Star, Trash2 } from "lucide-react";
import { parseReviewUrl } from "@zcode/shared";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { CommitFileAdditions, CommitFileDeletions } from "@/components/ai-elements/commit.js";
import type { PullRequestSummary, ReviewRecord } from "./contract.js";
import { isFindingOpen } from "./reviewCenterModel.js";
import type { ReviewRepoGroup } from "./useReviewCenter.js";

/** 页面级一次性提示条（发起失败 / 配置已保存等结果反馈），关闭由父层清空状态。 */
export function NoticeBar({ message, onClose }: { message: string; onClose: () => void }) {
  return (
    <div className="flex items-center gap-2 flex-none border-b border-border px-4 py-2 text-ui-sm text-foreground-subtle">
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

/** 菜单行沿用共享下拉菜单的行基线（min-h-7 / rounded-md / px-2 / gap-2 / text-ui-base），
 *  悬停底色用 bg-menu-hover；当前分组用尾部对勾标记，不做整行铺色（DESIGN「Menus」）。 */
const repoMenuItemClass =
  "flex min-h-7 w-full items-center gap-2 rounded-md px-2 py-1 text-left text-ui-base/relaxed text-foreground hover:bg-menu-hover";

/** 仓库卡（左列，v7.2）：标星 + …菜单（编辑 CR / 移动到分组 / 移除仓库）+ 评审中徽章 + 路径 + MR 数。
 *  本地/远程徽章移除（用户裁决：仓库卡代表仓库本身，分支没有本地远程可言）。
 *  2026-12-05 裁决：菜单内「＋新建分组…」移除——建组入口只剩列表头「新建分组」，这里只能选已有组。 */
export function RepoCard({
  group,
  selected,
  starred,
  runningCount,
  groups,
  currentGroup,
  onSetGroup,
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
  /** v7 手动分组：组名列表与当前归属；缺省时不渲染分组控件。 */
  groups?: string[];
  currentGroup?: string | null;
  onSetGroup?: (group: string | null) => void;
  onStar: () => void;
  onSelect: () => void;
  onEditConfig: () => void;
  onRemoveRepo?: () => void;
}) {
  const menuRef = useRef<HTMLDetailsElement | null>(null);
  // 选中任一菜单项后收起下拉（原生 details 不自动收）。
  const closeMenu = () => {
    if (menuRef.current) menuRef.current.open = false;
  };
  // 点击卡片 / 列表其他区域时收起已展开的菜单（原型 document 监听同款；菜单内点击
  // 已 stopPropagation，不会误收）。
  useEffect(() => {
    const close = () => closeMenu();
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, []);
  return (
    <div
      role="button"
      tabIndex={0}
      className={cn(
        // 列表行卡片（DESIGN：首层圆角容器 rounded-xl；选中用 bg-selected，不另造蓝边）。
        "mb-1 cursor-pointer rounded-xl border px-2.5 py-2 text-left",
        selected ? "border-border bg-selected" : "border-transparent hover:bg-hover",
      )}
      onClick={onSelect}
      onKeyDown={(event) => {
        if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
          onSelect();
        }
      }}
    >
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          aria-label="标星"
          className={cn(
            "flex-none rounded-md p-0.5",
            starred ? "text-amber-500" : "text-foreground-subtlest hover:text-foreground-subtle",
          )}
          onClick={(event) => {
            event.stopPropagation();
            onStar();
          }}
        >
          <Star className={cn("size-3.5", starred && "fill-current")} />
        </button>
        <span className="min-w-0 flex-1 truncate text-ui-base font-medium text-foreground">
          {group.name}
        </span>
        {runningCount ? (
          // §7.4 运行徽章：活动态用蓝色（同选中卡 border-blue-500 的活动色先例），
          // 数字为归属本卡的运行中评审会话数。
          <span className="flex-none rounded bg-background-secondary px-1.5 text-ui-xs text-blue-500">
            评审中 {runningCount}
          </span>
        ) : null}
        {groups && onSetGroup ? (
          <details
            ref={menuRef}
            className="relative flex-none"
            onClick={(event) => event.stopPropagation()}
          >
            <summary
              aria-label="仓库操作"
              className="flex size-6 cursor-pointer list-none items-center justify-center rounded-md text-foreground-subtlest hover:bg-hover hover:text-foreground [&::-webkit-details-marker]:hidden"
            >
              <MoreHorizontal className="size-3.5" />
            </summary>
            <div className="absolute right-0 z-20 mt-1 flex w-44 flex-col gap-0.5 rounded-lg border border-popover-border bg-menu p-1 text-foreground shadow-md">
              <button
                type="button"
                className={repoMenuItemClass}
                onClick={(event) => {
                  event.stopPropagation();
                  closeMenu();
                  onEditConfig();
                }}
              >
                <Settings2 className="size-3.5 text-foreground-subtlest" />
                编辑 CR
              </button>
              <div className="px-2 pb-1 pt-1.5 text-ui-xs text-foreground-subtlest">移动到分组</div>
              <button
                type="button"
                className={cn(
                  repoMenuItemClass,
                  currentGroup == null ? "text-foreground" : "text-foreground-subtle",
                )}
                onClick={(event) => {
                  event.stopPropagation();
                  closeMenu();
                  onSetGroup(null);
                }}
              >
                <Folder className="size-3.5 text-foreground-subtlest" />
                <span className="min-w-0 flex-1 truncate">未分组</span>
                {currentGroup == null ? <Check className="size-3.5" /> : null}
              </button>
              {groups.map((name) => (
                <button
                  key={name}
                  type="button"
                  className={cn(
                    repoMenuItemClass,
                    currentGroup === name ? "text-foreground" : "text-foreground-subtle",
                  )}
                  onClick={(event) => {
                    event.stopPropagation();
                    closeMenu();
                    onSetGroup(name);
                  }}
                >
                  <Folder className="size-3.5 text-foreground-subtlest" />
                  <span className="min-w-0 flex-1 truncate">{name}</span>
                  {currentGroup === name ? <Check className="size-3.5" /> : null}
                </button>
              ))}
              {onRemoveRepo ? (
                <>
                  <div className="my-1 h-px bg-border" />
                  <button
                    type="button"
                    className={cn(repoMenuItemClass, "text-destructive")}
                    onClick={(event) => {
                      event.stopPropagation();
                      closeMenu();
                      onRemoveRepo();
                    }}
                  >
                    <Trash2 className="size-3.5" />
                    {/* 合并卡只删注册表条目，本地卡保留——文案如实区分，避免误解为删整卡。 */}
                    {group.kind === "remote" ? "移除仓库" : "移除添加的仓库"}
                  </button>
                </>
              ) : null}
            </div>
          </details>
        ) : null}
      </div>
      <div className="mt-0.5 truncate font-mono text-ui-xs text-foreground-subtlest">
        {/* §7.4 合并卡：身份路径在前（hostname/owner/repo），本地磁盘路径保留在后。 */}
        {group.remotePath ? `${group.remotePath} · ` : ""}
        {group.path}
      </div>
      {/* 2026-12-07 用户裁决：这一行只讲 MR——「已克隆 / 有本地变更」与判断 MR 无关，去掉。 */}
      <div className="mt-0.5 text-ui-xs text-foreground-subtle">
        {group.prsLoading
          ? "MR 加载中…"
          : group.prError
            ? `MR 加载失败：${group.prError}`
            : group.prsLoaded
              ? `开放 MR ${group.prs.length}`
              : "点击查看 MR"}
      </div>
    </div>
  );
}

/** 仓库对象页（v7.2）：仓库头（名称 + 路径 + [批量 CR]）+ 开放 MR 列表。
 *  「本地未提交变更」卡片移除（S1 走会话内 Git 中心发起）；本地/远程徽章移除。 */
export function RepoDetail({
  group,
  mrQuery,
  mrStarOnly,
  starredMrs,
  records,
  runningSessionIds,
  batchPending,
  onMrQuery,
  onMrStarOnly,
  onStarMr,
  onOpenMr,
  onStartMr,
  onOpenBatch,
  onJumpRunningSession,
  creatingKey,
  launchPending,
}: {
  group: ReviewRepoGroup;
  mrQuery: string;
  mrStarOnly: boolean;
  starredMrs: Record<string, boolean>;
  records: ReviewRecord[];
  /** §7.4 进度可见：运行中的评审会话 id（MR 行据此禁用发起 + 显示「评审中↗」跳转）。 */
  runningSessionIds?: ReadonlySet<string>;
  /** 批量 CR 进行中（任一 MR 会话创建中）：入口按钮禁用，防并发批量。 */
  batchPending?: boolean;
  /** 创建中目标键（与 MR 行键同口径）：命中行显示「创建中…」。 */
  creatingKey?: string | null;
  /** 评审会话创建进行中（任一路径）：发起入口禁用，防「点了没反应 → 再点一次」的重复发起。 */
  launchPending?: boolean;
  onMrQuery: (value: string) => void;
  onMrStarOnly: (value: boolean) => void;
  onStarMr: (key: string) => void;
  onOpenMr: (summary: PullRequestSummary) => void;
  onStartMr: (summary: PullRequestSummary) => void;
  /** v7.2 BATCHCR-01：打开跨仓库批量 CR 弹窗。 */
  onOpenBatch: () => void;
  /** v7.2 RUN-02：跳到该 MR 运行中的评审会话。 */
  onJumpRunningSession: (sessionId: string) => void;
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
   *  运行中 = 该 MR 的任一评审记录会话仍在运行（§7.4 进度可见，事件驱动零轮询）。
   *  运行判断跨归属且不取首条：同一 MR 的对象 / 会话发起记录任一在跑都算（v7.2 RUN-01）。 */
  const mrBadges = (summary: PullRequestSummary) => {
    const related = records.filter(
      (record) =>
        record.target.source.kind === "pull-request" &&
        record.target.source.ref.owner === summary.ref.owner &&
        record.target.source.ref.repo === summary.ref.repo &&
        record.target.source.ref.number === summary.ref.number,
    );
    const runningRecord = related.find((record) => runningSessionIds?.has(record.sessionId));
    return {
      cr: related.flatMap((record) => record.findings).filter(isFindingOpen).length,
      reviewed: related.length > 0,
      runningSessionId: runningRecord?.sessionId ?? null,
    };
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
      <div className="mb-3 flex items-start gap-2">
        <div className="min-w-0">
          <h2 className="text-ui-lg font-medium text-foreground">{group.name}</h2>
          <div className="mt-0.5 truncate font-mono text-ui-xs text-foreground-subtlest">
            {group.path}
          </div>
        </div>
        <span className="flex-1" />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={batchPending || launchPending}
          title={launchPending ? "正在创建评审会话，请稍候" : undefined}
          onClick={onOpenBatch}
        >
          批量 CR
        </Button>
      </div>

      <div className="mb-2 flex items-center gap-1">
        <Input
          className="min-w-0 flex-1"
          placeholder="搜索 MR 标题 / 编号…"
          value={mrQuery}
          onChange={(event) => onMrQuery(event.target.value)}
          aria-label="搜索 MR"
        />
        {/* 标星筛选与左列同一形态（图标开关），两处不再一个复选框一个按钮。 */}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="只看标星"
          aria-pressed={mrStarOnly}
          title="只看标星"
          className={cn("flex-none", mrStarOnly ? "text-amber-500" : "text-foreground-subtlest")}
          onClick={() => onMrStarOnly(!mrStarOnly)}
        >
          <Star className={cn("size-4", mrStarOnly && "fill-current")} />
        </Button>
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
          const badges = mrBadges(mr);
          const creating = creatingKey === key;
          return (
            <div
              key={key}
              role="button"
              tabIndex={0}
              className="mb-1.5 cursor-pointer rounded-xl border border-border px-3 py-2 hover:bg-hover"
              onClick={() => onOpenMr(mr)}
              onKeyDown={(event) => {
                if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
                  onOpenMr(mr);
                }
              }}
            >
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  aria-label="标星"
                  className={cn(
                    "flex-none rounded-md p-0.5",
                    starred
                      ? "text-amber-500"
                      : "text-foreground-subtlest hover:text-foreground-subtle",
                  )}
                  onClick={(event) => {
                    event.stopPropagation();
                    onStarMr(key);
                  }}
                >
                  <Star className={cn("size-3.5", starred && "fill-current")} />
                </button>
                <span className="flex-none font-mono text-ui-xs text-foreground-subtle">
                  #{mr.ref.number}
                </span>
                <span className="min-w-0 flex-1 truncate text-ui-base font-medium text-foreground">
                  {mr.title}
                </span>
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
                {badges.runningSessionId ? (
                  // v7.2 RUN-02：运行中徽章 = 跳转按钮，点击切到评审会话。
                  <button
                    type="button"
                    className="flex-none rounded bg-background-secondary px-1.5 text-ui-xs text-blue-500 hover:underline"
                    title="跳转到评审会话"
                    onClick={(event) => {
                      event.stopPropagation();
                      onJumpRunningSession(badges.runningSessionId as string);
                    }}
                  >
                    评审中 ↗
                  </button>
                ) : null}
                {/* 行内动作成对等重：发起 CR 用描边按钮（每行都有，不占主按钮分量），
                    打开用幽灵按钮 + 箭头图标；整行点击仍可直接打开。 */}
                {creating ? (
                  <span className="flex-none rounded bg-background-secondary px-1.5 text-ui-xs text-blue-500">
                    创建中…
                  </span>
                ) : null}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="flex-none"
                  disabled={Boolean(badges.runningSessionId) || launchPending}
                  title={
                    badges.runningSessionId
                      ? "评审进行中，不能重复发起"
                      : launchPending
                        ? "正在创建评审会话，请稍候"
                        : undefined
                  }
                  onClick={(event) => {
                    event.stopPropagation();
                    onStartMr(mr);
                  }}
                >
                  发起 CR
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="flex-none text-foreground-subtle"
                  aria-label="打开 MR 详情"
                  onClick={(event) => {
                    event.stopPropagation();
                    onOpenMr(mr);
                  }}
                >
                  打开
                  <ArrowRight className="size-3.5" />
                </Button>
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

/**
 * 删除评审记录的二次确认（2026-12-07 用户实测「按会话的 CR 记录无法删除」）。
 * 删除不可恢复，所以必须确认；文案如实说明只删本机记录，不动原会话与已发布的 Git 评论。
 */
export function ConfirmDeleteRecordDialog({
  record,
  pending,
  onCancel,
  onConfirm,
}: {
  /** null = 不显示。 */
  record: ReviewRecord | null;
  pending?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  if (!record) {
    return null;
  }
  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-10"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-sm rounded-2xl border border-border bg-background p-5">
        <h2 className="text-lg font-medium text-foreground">删除这条评审记录？</h2>
        <div className="mt-2 truncate text-ui-base text-foreground-subtle">
          {record.subtitle ?? record.title ?? "会话评审"}
        </div>
        <div className="mt-3 rounded-xl border border-border/60 bg-background-secondary p-3 text-ui-xs text-foreground-subtlest">
          删除后无法恢复。只删除本机的评审记录，原会话和已经发布到 Git 的评论都不受影响。
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <Button
            type="button"
            variant="secondary"
            size="lg"
            className="h-9 px-4"
            disabled={pending}
            onClick={onCancel}
          >
            取消
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="lg"
            className="h-9 px-4"
            disabled={pending}
            onClick={onConfirm}
          >
            {pending ? "删除中…" : "删除"}
          </Button>
        </div>
      </div>
    </div>
  );
}

/**
 * 单行名称输入弹窗（v7.2 GROUP-01 新建分组入口）。
 * 替代 window.prompt：Electron renderer 禁用 prompt（调用即失败，表现为点击无反应，
 * desktopCommandHandlers 同款结论），本产品内一律用弹窗收集输入。
 */
export function ReviewNameDialog({
  open,
  title,
  placeholder,
  confirmText,
  onSubmit,
  onClose,
}: {
  open: boolean;
  title: string;
  placeholder?: string;
  confirmText?: string;
  /** name 为空串 / 取消时传 null，调用方据此跳过。 */
  onSubmit: (name: string | null) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  useEffect(() => {
    if (open) {
      setName("");
    }
  }, [open]);
  if (!open) {
    return null;
  }
  const trimmed = name.trim();
  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-10"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-sm rounded-2xl border border-border bg-background p-5">
        <h2 className="text-lg font-medium text-foreground">{title}</h2>
        <input
          className="mt-3 h-9 w-full rounded-lg border border-border bg-background px-3 text-ui-base text-foreground outline-none"
          placeholder={placeholder ?? "输入名称"}
          value={name}
          autoFocus
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && trimmed) {
              onSubmit(trimmed);
            }
          }}
          aria-label={title}
        />
        <div className="mt-4 flex justify-end gap-2">
          <Button
            type="button"
            variant="secondary"
            size="lg"
            className="h-9 px-4"
            onClick={onClose}
          >
            取消
          </Button>
          <Button
            type="button"
            size="lg"
            className="h-9 px-4"
            disabled={!trimmed}
            onClick={() => onSubmit(trimmed)}
          >
            {confirmText ?? "确定"}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** 添加仓库弹层（v7.2 ADDREPO-01，按仓库左列「+」唯一入口）：粘贴仓库 / MR 地址 →
 *  解析预览 → [添加仓库]。只做「把仓库加入列表」一件事，无任何评审发起动作
 *  （用户裁决：+ 操作后不是审批，而是添加这个仓库地址；只读 / 克隆双按钮已删）。 */
export function AddRepoDialog({
  value,
  target,
  onValue,
  onClose,
  onAddRepo,
}: {
  value: string;
  target: ReturnType<typeof parseReviewUrl> | null;
  onValue: (value: string) => void;
  onClose: () => void;
  onAddRepo: () => void;
}) {
  const trimmed = value.trim();
  // 预览名：URL 最后一段（剥 .git 后缀），与仓库卡名称同一推导口径。
  const parsedName = trimmed
    ? trimmed.split("/").pop()?.replace(/\.git$/i, "") || trimmed
    : "";
  const canConfirm = trimmed.length > 0 && (!target || target.kind !== "invalid");
  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-10"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-xl rounded-2xl border border-border bg-background p-5">
        <h2 className="text-lg font-medium text-foreground">添加仓库</h2>
        <div className="mt-1 text-ui-base text-foreground-subtle">
          粘贴仓库地址，加入左侧列表；MR 评审请在会话里贴链接或走仓库 MR 列表。
        </div>
        <input
          className="mt-3 h-10 w-full rounded-lg border border-border bg-background px-3 font-mono text-ui-base text-foreground outline-none"
          placeholder="粘贴仓库地址（如 git.n.xiaomi.com/group/project/repo.git）"
          value={value}
          autoFocus
          onChange={(event) => onValue(event.target.value)}
          aria-label="仓库地址"
        />
        {trimmed && target ? (
          <div className="mt-3 rounded-xl border border-border px-3 py-2.5">
            {target.kind === "invalid" ? (
              <div className="text-ui-base text-destructive">链接无法识别</div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-ui-base text-foreground">{parsedName}</span>
                <span className="rounded-full bg-background-secondary px-2 py-0.5 text-ui-xs text-foreground-subtle">
                  {target.owner}/{target.repo}
                </span>
                <span className="flex-1" />
                <span className="text-ui-xs text-foreground-subtlest">
                  仓库地址 · 加入左侧仓库列表
                </span>
              </div>
            )}
          </div>
        ) : null}
        <div className="mt-3 rounded-xl border border-border/60 bg-background-secondary p-3 text-ui-xs text-foreground-subtlest">
          MR 评审入口：会话贴链接 / Git 中心，或仓库 MR 列表行内「发起 CR」与批量 CR。
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <Button
            type="button"
            variant="secondary"
            size="lg"
            className="h-9 px-4"
            onClick={onClose}
          >
            取消
          </Button>
          <Button
            type="button"
            size="lg"
            className="h-9 px-4"
            disabled={!canConfirm}
            onClick={onAddRepo}
          >
            添加仓库
          </Button>
        </div>
      </div>
    </div>
  );
}
