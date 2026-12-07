// 发起 CR / 编辑 CR / 评审链接 的编排（docs/git/code-review-menu-design.md §8.3、NAV-02、§3.1b/§3.1c v7）。
// 弹层状态与三条发起路径（MR / 本地 / worktree）+ 外部链接路径都在这里，
// 页面只拿状态渲染弹层。CrConfig 继承链在此解析（MR → 仓库 → 内置默认；worktree 走源仓库）。
import { useCallback, useMemo, useRef, useState } from "react";
import { parseReviewUrl, pullRequestRepoKey } from "@zcode/shared";
import type { ReviewLaunchRequest } from "@/git-action-menu/index.js";
import {
  crConfigEntryKey,
  recordsForObject,
  resolveCrConfig,
  type ReviewObject,
} from "./reviewCenterModel.js";
import type { CrConfig, CrConfigScope, IPullRequestService, ReviewRecord } from "./contract.js";
import type { ReviewStartDialogResult } from "./ReviewStartDialog.js";

/** 评审发起 hook 的最小形状（类型源在 git-action-menu 公共入口，此处收口供 deps 声明）。 */
export interface UseReviewSessionLauncherShape {
  launch: (
    request: import("@/git-action-menu/index.js").ReviewLaunchRequest,
  ) => Promise<import("@/git-action-menu/index.js").ReviewLaunchResult>;
  launchExternal: (
    request: import("@/git-action-menu/index.js").ExternalReviewLaunchRequest,
  ) => Promise<import("@/git-action-menu/index.js").ReviewLaunchResult>;
  pending: boolean;
}

export interface ReviewStartDialogState {
  open: boolean;
  mode: "start" | "config";
  targetLabel: string;
  targetSubtitle?: string;
  hasMr: boolean;
  canFix: boolean;
  /** §7.4 第 2 步：无本地克隆但可克隆编排（Desktop + PR 服务在场）——「自己处理」可点，先克隆再修。 */
  canClone?: boolean;
  /** v7 §3.1b：worktree 发起时 base 可改（缺省 = 对象快照的合并目标）。 */
  worktreeBaseRef?: string;
  obj: ReviewObject | null;
  configScope: CrConfigScope | null;
  configChain: Array<{ key: string; scope: CrConfigScope }>;
  defaultHandling?: "fix" | "pub";
}

interface UseReviewStartFlowDeps {
  center: {
    records: ReviewRecord[];
    crConfigs: Array<{ scope: CrConfigScope; config: CrConfig }>;
    refresh: () => Promise<void>;
    saveCrConfig: (scope: CrConfigScope, config: CrConfig | null) => Promise<void>;
    addRepoByUrl: (input: {
      url: string;
      label?: string;
    }) => Promise<{ ok: boolean; message?: string }>;
    loadRepoGroups: () => Promise<void>;
  };
  reviewLauncher: UseReviewSessionLauncherShape;
  /** §7.4 克隆编排端口：无本地克隆的远程 MR 选「自己处理」时先克隆再走本地路径。 */
  pullRequestService?: Pick<IPullRequestService, "clonePullRequestWorkspace">;
  /** 克隆入口宿主门禁：克隆目录暂无项目归属方案，仅 Desktop 本地宿主开放（§7.4 第 3 步）。 */
  canCloneMr?: boolean;
  workspacePath: string;
  openObject: (obj: ReviewObject) => Promise<void>;
  setNotice: (message: string) => void;
  toastLaunched: string;
  showToast: (message: string) => void;
}

/**
 * MR 对象 → 发起请求（S2 本地 cwd / S4 远程 identity 同一映射）。
 * 导出供批量 CR 复用：单 MR 发起与批量逐 MR 发起必须走同一条 scope 判定，
 * 避免两处映射漂移（本地卡带 workspacePath 走 repo scope，纯远程走 external-repo）。
 */
export function buildMrLaunchRequest(
  obj: Extract<ReviewObject, { kind: "pull-request" }>,
  options: {
    workspacePath: string;
    handlingMode: "fix" | "pub";
    publishMode?: "confirm" | "auto";
    /** v7.3（§8.7）：评审完成后自动修复发现项。 */
    autoFix?: boolean;
    autoFixPriority?: ReviewStartDialogResult["autoFixPriority"];
    config?: CrConfig;
    sessionProject?: string;
  },
): ReviewLaunchRequest {
  if (obj.workspacePath) {
    return {
      scope: {
        kind: "repo",
        repoRoot: obj.repoRoot ?? obj.workspacePath,
        workspacePath: obj.workspacePath,
      },
      pullRequestRef: obj.ref,
      handlingMode: options.handlingMode,
      ...(options.publishMode === "auto" ? { publishMode: options.publishMode } : {}),
      ...(options.config ? { crConfig: options.config } : {}),
      ...(options.sessionProject ? { sessionProject: options.sessionProject } : {}),
      ...(options.autoFix
        ? { autoFix: true, autoFixPriority: options.autoFixPriority }
        : {}),
    };
  }
  return {
    scope: {
      kind: "external-repo",
      repoRoot: pullRequestRepoKey(
        obj.repoIdentity ?? {
          host: obj.ref.host,
          owner: obj.ref.owner,
          repo: obj.ref.repo,
        },
      ),
      workspacePath: options.workspacePath,
    },
    pullRequestRef: obj.ref,
    handlingMode: options.handlingMode,
    ...(options.publishMode === "auto" ? { publishMode: options.publishMode } : {}),
    ...(options.config ? { crConfig: options.config } : {}),
    ...(options.sessionProject ? { sessionProject: options.sessionProject } : {}),
  };
}

/**
 * 发起中目标键：与 MR 行键（owner/repo#number）同口径，创建期间据此标「创建中」并门禁。
 * 2026-12-06：确认后到记录登记完成前目标行不再可点（原先只有「已有记录在运行」才禁用）。
 */
function launchKeyOf(obj: ReviewObject | null | undefined): string | null {
  if (!obj) return null;
  if (obj.kind === "pull-request") return `${obj.ref.owner}/${obj.ref.repo}#${obj.ref.number}`;
  if (obj.kind === "worktree") return obj.worktreePath;
  if (obj.kind === "local") return obj.repoRoot;
  return null;
}

/** 发起 / 配置 / 链接三条编排；弹窗初始配置按继承链解析，临时修改不落盘（CFG-02）。 */
export function useReviewStartFlow(deps: UseReviewStartFlowDeps) {
  const {
    reviewLauncher,
    pullRequestService,
    canCloneMr,
    workspacePath,
    openObject,
    setNotice,
    toastLaunched,
    showToast,
  } = deps;
  // 服务面按成员解构（hooks 依赖数组使用稳定成员引用，不依赖整包对象）。
  const { refresh, saveCrConfig, addRepoByUrl, loadRepoGroups, records, crConfigs } = deps.center;
  const [startDialog, setStartDialog] = useState<ReviewStartDialogState | null>(null);
  // §7.4 克隆编排进行中：弹窗保持打开 + pending（防重复确认），失败保留弹窗可改选 MR评论。
  const [clonePending, setClonePending] = useState(false);
  // 创建期间门禁（2026-12-06）：确认后到记录登记完成前，目标行标「创建中」、发起入口禁用。
  const [creatingKey, setCreatingKey] = useState<string | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkValue, setLinkValue] = useState("");
  const sessionHintRef = useRef<string>("");
  const initialConfigRef = useRef<CrConfig>({ workflow: "review" });
  const linkTarget = useMemo(
    () => (linkOpen ? parseReviewUrl(linkValue) : null),
    [linkOpen, linkValue],
  );

  const crConfigChainFor = useCallback(
    (chain: Array<{ key: string; scope: CrConfigScope }>) =>
      resolveCrConfig(
        crConfigs,
        chain.map((entry) => ({ key: entry.key, scope: entry.scope })),
      ),
    [crConfigs],
  );

  const openStartDialogFor = useCallback((obj: ReviewObject) => {
    const chain: Array<{ key: string; scope: CrConfigScope }> = [];
    let targetLabel: string;
    let hasMr = false;
    let canFix = false;
    let configScope: CrConfigScope;
    let worktreeBaseRef: string | undefined;
    if (obj.kind === "pull-request") {
      hasMr = true;
      canFix = Boolean(obj.workspacePath);
      targetLabel = `${obj.ref.owner}/${obj.ref.repo} #${obj.ref.number}`;
      // §7.4：仓库身份（repoIdentity）在场时配置继承键优先 remote-repo——合并卡
      // （本地命中克隆）换检出目录配置不丢；本地路径级配置作继承链后备。
      if (obj.repoIdentity) {
        configScope = { kind: "remote-repo", identity: obj.repoIdentity };
        chain.push({
          key: crConfigEntryKey({ scope: configScope, config: { workflow: "" } }),
          scope: configScope,
        });
        if (obj.repoRoot) {
          chain.push({ key: `repo:${obj.repoRoot}`, scope: { kind: "repo", repoRoot: obj.repoRoot } });
        }
      } else if (obj.repoRoot) {
        // 纯本地 MR：配置链落所属仓库（§8.3 继承顺序 MR → 仓库 → 默认）。
        configScope = { kind: "repo", repoRoot: obj.repoRoot };
        chain.push({ key: `repo:${obj.repoRoot}`, scope: configScope });
      } else {
        configScope = {
          kind: "remote-repo",
          identity: obj.repoIdentity ?? {
            host: obj.ref.host,
            owner: obj.ref.owner,
            repo: obj.ref.repo,
          },
        };
        chain.push({
          key: crConfigEntryKey({ scope: configScope, config: { workflow: "" } }),
          scope: configScope,
        });
      }
    } else if (obj.kind === "local") {
      canFix = true;
      targetLabel = `${obj.name} 本地变更`;
      configScope = { kind: "repo", repoRoot: obj.repoRoot };
      chain.push({ key: `repo:${obj.repoRoot}`, scope: configScope });
    } else if (obj.kind === "worktree") {
      // v7 §3.1b：worktree CR = 分支 vs 合并目标；修复 cwd = worktree 本身。
      canFix = true;
      targetLabel = `${obj.name} worktree（${obj.branch ?? ""} → ${obj.baseRef}）`;
      // 配置继承源仓库（spec §10.6）：不为 worktree 单设作用域，检出目录换了配置不丢。
      const inheritRoot = obj.sourceRepoRoot ?? obj.worktreePath;
      configScope = { kind: "repo", repoRoot: inheritRoot };
      chain.push({ key: `repo:${inheritRoot}`, scope: configScope });
      worktreeBaseRef = obj.baseRef;
    } else {
      targetLabel = obj.name;
      configScope = { kind: "repo", repoRoot: obj.path };
      chain.push({ key: `repo:${obj.path}`, scope: configScope });
    }
    const existing = recordsForObject(records, obj);
    // 会话策略透明（SESS-01）：已有记录说明重新评审新开、问题状态保留。
    sessionHintRef.current = existing
      ? "已有评审记录；重新评审将新开会话，发现项与修复状态已结构化保留。同版本追问请进入原会话继续。"
      : "将新开评审会话（后续同版本追问可续用）。";
    setStartDialog({
      open: true,
      mode: "start",
      targetLabel,
      ...(obj.kind === "pull-request" ? { targetSubtitle: obj.summary.title } : {}),
      hasMr,
      canFix,
      // §7.4：无本地克隆的远程 MR，Desktop + PR 服务在场时开放克隆编排（第 2 步）。
      ...(obj.kind === "pull-request" && !canFix && pullRequestService && canCloneMr
        ? { canClone: true }
        : {}),
      ...(worktreeBaseRef !== undefined ? { worktreeBaseRef } : {}),
      obj,
      configScope,
      configChain: chain,
      ...(existing[0]?.handlingMode ? { defaultHandling: existing[0].handlingMode } : {}),
    });
    initialConfigRef.current = crConfigChainFor(chain);
  }, [records, crConfigChainFor, pullRequestService, canCloneMr]);

  const openConfigDialog = useCallback(
    (scope: CrConfigScope, label: string) => {
      const chain = [{ key: crConfigEntryKey({ scope, config: { workflow: "" } }), scope }];
      setStartDialog({
        open: true,
        mode: "config",
        targetLabel: label,
        hasMr: false,
        canFix: true,
        obj: null,
        configScope: scope,
        configChain: chain,
      });
      initialConfigRef.current = crConfigChainFor(chain);
    },
    [crConfigChainFor],
  );

  const runStartConfirm = useCallback(
    async (dialog: ReviewStartDialogState, result: ReviewStartDialogResult) => {
      if (dialog.mode === "config") {
        if (dialog.configScope) {
          await saveCrConfig(dialog.configScope, result.config);
          setNotice("CR 配置已保存");
        }
        return;
      }
      // §7.4 第 2 步：无本地克隆的远程 MR 选「自己处理」→ 弹窗内克隆编排。
      // 克隆期间弹窗保持 pending（防重复确认）；失败保留弹窗可改选 MR评论；
      // 成功后关闭弹窗，以克隆目录为仓库工作区走既有本地发起路径（S2 语义）。
      if (
        dialog.obj?.kind === "pull-request" &&
        !dialog.obj.workspacePath &&
        result.handlingMode === "fix" &&
        dialog.canClone &&
        pullRequestService
      ) {
        const obj = dialog.obj;
        setClonePending(true);
        try {
          const cloned = await pullRequestService.clonePullRequestWorkspace({
            identity:
              obj.repoIdentity ?? {
                host: obj.ref.host,
                owner: obj.ref.owner,
                repo: obj.ref.repo,
              },
            ref: obj.ref,
          });
          setStartDialog(null);
          setNotice(cloned.cloned ? "克隆完成，开始评审" : "复用已有克隆，开始评审");
          const launched = await reviewLauncher.launch({
            scope: {
              kind: "repo",
              repoRoot: cloned.workspacePath,
              workspacePath: cloned.workspacePath,
            },
            pullRequestRef: obj.ref,
            handlingMode: result.handlingMode,
            // 克隆产物是 reviews/ 受管落点：显式下发为会话 cwd（§7.4 Host 白名单），
            // 事实块「工作区（你的 cwd）」与真实执行目录一致。
            sessionCwd: cloned.workspacePath,
            ...(result.publishMode === "auto" ? { publishMode: result.publishMode } : {}),
            ...(result.autoFix ? { autoFix: true, autoFixPriority: result.autoFixPriority } : {}),
            ...(result.config ? { crConfig: result.config } : {}),
          });
          if (launched.ok) {
            showToast(toastLaunched);
            await refresh();
          } else if (launched.code === "review_in_flight") {
            setNotice("已有评审正在创建，请稍候");
          } else {
            setNotice(`发起评审失败：${launched.message ?? launched.code}`);
          }
          return;
        } catch (thrown) {
          setNotice(
            `克隆失败：${thrown instanceof Error ? thrown.message : String(thrown)}；可改选「MR评论」，或自行克隆仓库并添加为本地工作区后重试`,
          );
          return;
        } finally {
          setClonePending(false);
        }
      }
      setStartDialog(null);
      // 弹窗立刻关闭，但后面还要跑范围解析（git）/ 项目解析 / 建会话 / 登记记录：
      // 先给一条「创建中」提示，避免「点了没反应、以为卡住」（2026-12-06）。
      showToast("正在创建评审会话…");
      let request: ReviewLaunchRequest | null = null;
      if (dialog.obj?.kind === "worktree") {
        // v7 §3.1b：worktree CR = 分支 vs base（弹窗可改 base，缺省对象快照）；
        // 无 MR 不发表（publishMode 不传），修复 cwd 由 Host 侧 scope.worktreePath 决定。
        request = {
          scope: {
            kind: "worktree",
            worktreePath: dialog.obj.worktreePath,
            baseRef: result.worktreeBaseRef ?? dialog.obj.baseRef,
          },
          handlingMode: result.handlingMode,
          ...(result.autoFix ? { autoFix: true, autoFixPriority: result.autoFixPriority } : {}),
          ...(result.config ? { crConfig: result.config } : {}),
          // v7.2 SESSPROJ-01：新会话归属项目（会话 tab 分组键随记录落盘）。
          sessionProject: result.sessionProject,
        };
      } else if (dialog.obj?.kind === "pull-request") {
        const obj = dialog.obj;
        request = buildMrLaunchRequest(obj, {
          workspacePath,
          handlingMode: result.handlingMode,
          ...(result.publishMode === "auto" ? { publishMode: result.publishMode } : {}),
          autoFix: result.autoFix,
          autoFixPriority: result.autoFixPriority,
          ...(result.config ? { config: result.config } : {}),
          sessionProject: result.sessionProject,
        });
      } else if (dialog.obj?.kind === "local") {
        request = {
          scope: {
            kind: "repo",
            repoRoot: dialog.obj.repoRoot,
            workspacePath: dialog.obj.workspacePath,
          },
          sourceId: result.sourceId === "branch-comparison" ? "branch-comparison" : "unstaged",
          handlingMode: result.handlingMode,
          ...(result.autoFix ? { autoFix: true, autoFixPriority: result.autoFixPriority } : {}),
          ...(result.config ? { crConfig: result.config } : {}),
          sessionProject: result.sessionProject,
        };
      }
      if (!request) {
        setNotice("该对象暂不支持发起评审");
        return;
      }
      const launched = await reviewLauncher.launch(request);
      if (launched.ok) {
        showToast(toastLaunched);
        await refresh();
        if (dialog.obj) await openObject(dialog.obj);
      } else if (launched.code === "review_no_changes") {
        setNotice("没有可评审的变更（零变更不空跑）");
      } else if (launched.code === "review_in_flight") {
        setNotice("已有评审正在创建，请稍候");
      } else {
        setNotice(`发起评审失败：${launched.message ?? launched.code}`);
      }
    },
    [
      refresh,
      saveCrConfig,
      toastLaunched,
      showToast,
      openObject,
      reviewLauncher,
      pullRequestService,
      setNotice,
      workspacePath,
    ],
  );

  /**
   * 确认发起：创建期间（范围解析 → 建会话 → 登记记录）置 creatingKey，目标行「创建中」且
   * 发起入口禁用；结束（成功 / 失败 / 抛错）统一清零。启动器本身单飞，重复发起只会被拒。
   */
  const handleStartConfirm = useCallback(
    async (result: ReviewStartDialogResult) => {
      const dialog = startDialog;
      if (!dialog) return;
      setCreatingKey(launchKeyOf(dialog.obj));
      try {
        await runStartConfirm(dialog, result);
      } finally {
        setCreatingKey(null);
      }
    },
    [runStartConfirm, startDialog],
  );

  /**
   * v7.2 添加仓库（纯加仓库，用户裁决「+ 操作后不是审批，而是添加这个仓库地址」）：
   * 解析地址 → addRepoByUrl 入注册表 → 刷新仓库列表；弹层内无任何评审发起动作
   * （S3 外部 MR 只读评审回归会话内 Git 中心贴链接）。
   */
  const handleAddRepoConfirm = useCallback(async () => {
    if (!linkValue.trim()) return;
    const result = await addRepoByUrl({ url: linkValue.trim() });
    setNotice(result.ok ? "仓库已加入列表" : `添加仓库失败：${result.message ?? ""}`);
    if (result.ok) {
      setLinkOpen(false);
      setLinkValue("");
      await loadRepoGroups();
    }
  }, [addRepoByUrl, loadRepoGroups, linkValue, setNotice]);

  return {
    startDialog,
    setStartDialog,
    openStartDialogFor,
    openConfigDialog,
    handleStartConfirm,
    /** §7.4 克隆编排进行中（弹窗 pending 用）。 */
    clonePending,
    /** 创建期间目标键（MR 行键 / worktree 路径 / repoRoot）；无创建中目标时为 null。 */
    creatingKey,
    /** v7.2 添加仓库弹层（按仓库左列「+」）。 */
    linkOpen,
    setLinkOpen,
    linkValue,
    setLinkValue,
    /** 解析预览（owner/repo 展示）；invalid 时弹层显示无法识别。 */
    linkTarget,
    handleAddRepoConfirm,
    sessionHintRef,
    initialConfigRef,
  };
}
