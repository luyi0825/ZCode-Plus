// 评审会话发起编排（docs/git/code-review-menu-design.md §8.1、§8.3）。
//
// 复用「提升为全局工作流」的 createSession(firstInput) 模式：GUI 建一个新会话、首条用户消息
// 自动发送（要么整体接受要么被拒，没有「会话建了、消息没发」的中间态）。评审会话按设计是
// 后台运行：accepted 后不切换前台，用户从任务列表进入查看进度。
//
// 三条路径共用同一会话创建与登记：launch（本地 diff / MR，S1/S2）、launchRemoteMr
// （注册表远程仓库 MR，S4 免 clone）、launchExternal（链接 MR，S3：Host 代克隆检出 MR head，
// 会话 cwd = 克隆目录，agent 只跑只读 git diff，§6 2026-11-30 修订）。
//
// shortcut: 只读强制目前只有 prompt 一道防线（首条输入 = code-review 技能指向 + 纯事实块，
// 约束与输出契约单源在插件 SKILL.md，§12）；v4 createSession 命令 payload 尚不支持
// toolDenylist / Bash 只读策略下发，工具面收口等 §6.4 会话创建编排层落地后补齐。
// CrConfig 的 acp / model / thinking 随 createSession config 注入会话执行端（ACP 走 agentBackend*，
// 内置 Agent 走 modelSelection + options.reasoningLevel），同时落 runConfig 快照与配置存储
// （详情展示与下次默认）。
import { useCallback, useRef, useState } from "react";
import {
  parseModelPickerValue,
  parseRemoteReviewRepoKey,
  parseReviewUrl,
  pullRequestRepoKey,
} from "@zcode/shared";
import {
  buildExternalReviewSessionInput,
  buildReviewSessionInput,
  type IProjectService,
  type IReviewHistoryService,
  type IPullRequestService,
  type IReviewScopeService,
  type ReviewPlan,
  type ReviewScope,
  type ReviewSource,
  type ReviewTarget,
} from "./contract.js";
import { createCommandEnvelope } from "@/v4/commandFactory.js";
import {
  acquireWorkspaceConnection,
  type WorkspaceConnectionAgentService,
} from "@/v4/workspaceConnectionRegistry.js";
import { logger } from "@/logger.js";
import type { CrConfig, PullRequestRef, ReviewFinding } from "@zcode/shared";

export type ReviewLaunchResult =
  | { ok: true; sessionId: string }
  | { ok: false; code: string; message?: string };

/** 评审发起请求（§4.1、§8.3；v7 §3.1b/§3.1c）：作用域 × 变更来源（或 MR ref）× 处理方式 × 本次配置。 */
export interface ReviewLaunchRequest {
  /** repo / worktree 作用域走本地评审计划；external-repo 作用域 = 远程仓库 MR（S4）。 */
  scope: ReviewScope | { kind: "external-repo"; repoRoot: string; workspacePath: string };
  /** 与 GitDiffTextSourceId 同域；MR 来源时省略，二者互斥。 */
  sourceId?: "unstaged" | "staged" | "branch-comparison";
  /** sourceId = branch-comparison 时用户显式选定的基准分支；缺省按当前分支 upstream 比（spec §4）。 */
  baseRef?: string;
  /** MR 来源（S2）：diff 来自平台侧 patch。 */
  pullRequestRef?: PullRequestRef;
  /** 本次 CR 后的主路径（§8.3）：fix=本地修复 / pub=发布 MR 评论。 */
  handlingMode: "fix" | "pub";
  /** 发布模式（§9.4）；缺省 confirm。 */
  publishMode?: "confirm" | "auto";
  /**
   * v7.3（§8.7 功能一）：评审完成后自动修复发现项。只有审查中心发起弹窗传；
   * Git 中心发起与批量 CR 不传（不提供自动修复）。
   */
  autoFix?: boolean;
  /** 自动修复纳入的最低优先级门槛；autoFix 为 true 且缺省时按 P0+P1。 */
  autoFixPriority?: ReviewFinding["priority"];
  /** 本次评审生效的 CR 配置（发起弹窗值，含临时修改；runConfig 快照 + 首条输入注入）。 */
  crConfig?: CrConfig;
  /**
   * 受管评审目录作会话执行 cwd（§7.4 白名单）：仅克隆产物（reviews/ 落点）的调用方传——
   * Host 只放行该目录的 cwd，常规仓库工作区不传（保持会话 cwd = 发起工作区的既有行为）。
   */
  sessionCwd?: string;
  /**
   * v7 §3.1c 分账：会话内 Git 中心发起时传宿主会话 id（origin=session 登记进记录，
   * 归会话 tab）；审查中心菜单发起不传（origin=review-center 挂对象）。
   */
  originSessionId?: string;
  /**
   * v7.2：发起时选择的「会话项目」名（新会话归属项目）。发起编排按名字解析项目 id 作为
   * createSession 挂靠 context，并落进记录 `sessionProject`（会话 tab 分组键）。
   */
  sessionProject?: string;
}

/** 外部 MR 链接评审（S3）：免 clone，只读，登记到发起 workspace 的评审历史。 */
export interface ExternalReviewLaunchRequest {
  url: string;
  handlingMode: "fix" | "pub";
  publishMode?: "confirm" | "auto";
  crConfig?: CrConfig;
}

interface UseReviewSessionLauncherParams {
  /** 旧 Host / 远端 scope 不提供评审服务；缺失时发起直接失败（fail-fast，不静默）。 */
  reviewScopeService: IReviewScopeService | undefined;
  /** 评审历史服务：会话创建成功后登记记录，审查页据此列出。 */
  reviewHistoryService?: IReviewHistoryService;
  /** MR 来源（S2/S4）与外部评审（S3）的 PR 服务；缺失时 MR 评审不可用。 */
  pullRequestService?: IPullRequestService;
  /** 项目树：解析发起工作区归属的项目，Web 独立宿主的新会话必须挂靠（见 resolveOwningProjectId）。 */
  projectService?: Pick<IProjectService, "readTree" | "readProjects">;
  /** 当前 workspace 的 agent 连接载体；与会话体系同一连接口径。 */
  agentService: WorkspaceConnectionAgentService;
  workspacePath: string;
  workspaceIdentity?: string;
}

interface UseReviewSessionLauncherResult {
  launch: (request: ReviewLaunchRequest) => Promise<ReviewLaunchResult>;
  /** S3：外部 MR 链接只读评审（免 clone）。 */
  launchExternal: (request: ExternalReviewLaunchRequest) => Promise<ReviewLaunchResult>;
  /** 正在解析计划 / 创建会话：菜单项禁用，防重复发起。 */
  pending: boolean;
}

/** 把 CrConfig 里真正影响输入的部分（技能 / 自定义提示词）合并进评审首条输入（§8.3）。 */
function appendCrConfigToInput(inputText: string, crConfig: CrConfig | undefined): string {
  if (!crConfig) {
    return inputText;
  }
  const parts: string[] = [];
  if (crConfig.skill) {
    // 技能并入首条输入：指名技能作为评审关注流程，agent 会话内按技能指引执行。
    parts.push(`评审技能：请按「${crConfig.skill}」技能的流程与视角执行本次评审。`);
  }
  if (crConfig.customPrompt?.trim()) {
    // 自定义提示词只改变关注点，不削弱只读约束（§12）。
    parts.push(`用户自定义评审要求：\n${crConfig.customPrompt.trim()}`);
  }
  return parts.length > 0 ? `${inputText}\n\n${parts.join("\n\n")}` : inputText;
}

/** 远程 MR 评审（S4）的计划形状：单仓库变更事实，cwd 用发起 workspace（记录挂靠）。 */
function buildRemoteMrPlan(params: {
  repoRoot: string;
  workspacePath: string;
  ref: PullRequestRef;
  files: string[];
  additions: number;
  deletions: number;
}): ReviewPlan {
  const source: ReviewSource = { kind: "pull-request", ref: params.ref };
  return {
    target: {
      scope: {
        kind: "external-repo",
        repoRoot: params.repoRoot,
        workspacePath: params.workspacePath,
      },
      source,
    },
    repos: [
      {
        repoRoot: params.repoRoot,
        workspacePath: params.workspacePath,
        workspaceInRepoPath: "",
        repoKind: "main-tree",
        source,
        files: params.files,
        additions: params.additions,
        deletions: params.deletions,
        status: "pending",
      },
    ],
    skippedRoots: [],
    createdAt: Date.now(),
  };
}

export function useReviewSessionLauncher(
  params: UseReviewSessionLauncherParams,
): UseReviewSessionLauncherResult {
  const {
    reviewScopeService,
    reviewHistoryService,
    pullRequestService,
    projectService,
    agentService,
    workspacePath,
    workspaceIdentity,
  } = params;
  const [pending, setPending] = useState(false);
  // 同一帧内防重入的同步事实源（setPending 异步，单靠 state 挡不住双击）。
  const pendingRef = useRef(false);
  // identity 只 trim 一次，连接 scope 与 workspaceId 共用同一口径。
  const stableWorkspaceIdentity = workspaceIdentity?.trim() || undefined;

  /**
   * workspaceId 与 conversation 连接口径一致：identity 优先，否则路径
   * （与 launchWorkspaceId 同一规则，见 useSavedWorkflowLauncher.ts）。
   */
  const reviewWorkspaceId = useCallback(
    () => stableWorkspaceIdentity ?? workspacePath,
    [stableWorkspaceIdentity, workspacePath],
  );

  /**
   * 解析发起工作区归属的项目。Web 独立宿主的数据归属收口不变量：新建会话必须挂靠项目
   * 且 cwd = 项目唯一 root（project.remote-project-required / cwd-not-in-roots 门禁），
   * 评审会话遵循同一规则；Desktop 本地宿主门禁不拦，找不到项目时按原样发起（行为不变）。
   * UI 侧匹配放宽（大小写 / 斜杠归一），误判由 Host 端 roots 精确校验兜底拒绝。
   */
  const resolveOwningProjectId = useCallback(async (): Promise<string | null> => {
    if (!projectService) {
      return null;
    }
    const normalize = (value: string) => value.replace(/[\\/]+$/, "").toLowerCase();
    const target = normalize(workspacePath);
    try {
      const tree = await projectService.readTree();
      const matchesRoot = (rootPath: string) => normalize(rootPath) === target;
      // 门禁要求挂靠项目是单 root 且 root 即会话 cwd，优先精确命中的项目。
      const owning = tree.projects.find(
        (project) => project.roots.length === 1 && matchesRoot(project.roots[0]!.rootPath),
      );
      if (owning) {
        return owning.id;
      }
      // 工作区没有专属项目时，看已有任务是否落在某个满足门禁形状的项目里。
      for (const task of tree.tasks) {
        if (!task.projectId || !matchesRoot(task.workspacePath)) {
          continue;
        }
        const project = tree.projects.find((candidate) => candidate.id === task.projectId);
        if (project && project.roots.length === 1 && matchesRoot(project.roots[0]!.rootPath)) {
          return project.id;
        }
      }
      return null;
    } catch (error) {
      logger.warn("[review-launch] 项目归属解析失败，按无挂靠发起", {
        workspacePath,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }, [projectService, workspacePath]);

  /** v7.2：会话项目名 → 项目 id（发起弹窗 / 批量弹窗选择的归属项目）。找不到返回 null，
   *  不按名字猜相近项目；读取失败同样 null（按无挂靠发起，与 resolveOwningProjectId 同口径）。 */
  const resolveProjectIdByName = useCallback(
    async (name: string): Promise<string | null> => {
      if (!projectService || !name.trim()) {
        return null;
      }
      const target = name.trim();
      try {
        const projects = await projectService.readProjects();
        return projects.find((project) => !project.deleted && project.name === target)?.id ?? null;
      } catch (error) {
        logger.warn("[review-launch] 会话项目解析失败，按无挂靠发起", {
          name: target,
          error: error instanceof Error ? error.message : String(error),
        });
        return null;
      }
    },
    [projectService],
  );

  /** 创建后台评审会话（§8.1：不切前台）；会话仍建在当前 workspace 连接上，原文可追溯。
   *  cwd：仅受管评审目录（克隆产物 reviews/ 落点，Host 白名单放行）可传——事实块声明
   *  「你的 cwd」必须与真实执行目录一致；仓库工作区不传（无受控通道，保持发起工作区）。
   *  owningProjectId：v7.2 会话项目挂靠——undefined = 未选择（走 resolveOwningProjectId 既有
   *  推断）；null = 显式无挂靠（所选项目解析不到，不猜）；字符串 = 用户所选项目 id。 */
  const createReviewSession = useCallback(
    async (
      inputText: string,
      crConfig?: CrConfig,
      cwd?: string,
      owningProjectId?: string | null,
    ): Promise<ReviewLaunchResult> => {
      const lease = acquireWorkspaceConnection(
        {
          workspacePath,
          ...(stableWorkspaceIdentity ? { workspaceIdentity: stableWorkspaceIdentity } : {}),
        },
        agentService,
      );
      try {
        // Web 独立宿主的新会话必须挂靠项目；本地宿主（或未提供项目服务时）不带归属原样发起。
        // v7.2：发起弹窗选择了会话项目时用所选项目（解析不到 = 显式无挂靠），未选择走既有推断。
        const projectId =
          owningProjectId !== undefined ? owningProjectId : await resolveOwningProjectId();
        // CR 配置的执行端注入（§14 切片 5）：ACP 后端选 id（Host 解析受控注册表），
        // 内置 Agent 选 modelSelection（provider/model 形状）。选了就随会话创建生效。
        // 评审是后台会话：没人守着点权限确认，统一 guarded 模式放行只读探查
        // （git status/log、读文件）；写操作仍受 code-review 技能只读约束与权限闸门拦截。
        const sessionConfig: Record<string, unknown> = { mode: "guarded" };
        if (crConfig?.acp) {
          sessionConfig.agentBackendId = crConfig.acp;
          sessionConfig.agentBackendMode = "guarded";
          if (crConfig.model) sessionConfig.agentBackendModelId = crConfig.model;
          if (crConfig.thinking) sessionConfig.agentBackendThoughtLevel = crConfig.thinking;
        } else if (crConfig?.model) {
          const selection = parseModelPickerValue(crConfig.model);
          // 2026-12-05 修复：内置 Agent 的思考档位原先只落 runConfig 快照、不下发会话（选了没效果）。
          // 随 modelSelection.options.reasoningLevel 下发（与输入框新建会话同一口径）；未选档位不传，
          // 由 runtime 取模型默认。
          sessionConfig.modelSelection = crConfig.thinking
            ? { ...selection, options: { reasoningLevel: crConfig.thinking } }
            : selection;
        }
        const ack = await lease.transport.sendCommand(
          createCommandEnvelope({
            type: "createSession",
            payload: {
              workspaceId: reviewWorkspaceId(),
              // §7.4：跨目录评审以目标仓库为执行 cwd（workspaceId/记录归属仍是发起 workspace）。
              ...(cwd ? { cwd } : {}),
              firstInput: { text: inputText },
              ...(Object.keys(sessionConfig).length > 0 ? { config: sessionConfig } : {}),
            },
            sessionId: null,
          }),
          // context 只接受 undefined（不传）或具体 id；null 是「显式无归属」语义，不能传。
          projectId ? { projectId } : undefined,
        );
        if (ack.status !== "accepted" || ack.result?.type !== "createSession") {
          logger.warn("[review-launch] createSession(firstInput) 被拒", {
            workspacePath,
            status: ack.status,
            reasonCode: ack.reasonCode ?? null,
          });
          const code = ack.reasonCode ?? ack.status;
          // Web 独立宿主的工作区没有归属项目时给出可读指引，而不是裸错误码。
          const message =
            code === "project.remote-project-required"
              ? "当前工作区未归属任何项目：Web 端新建会话必须归属项目（与新建任务同一规则）。请先把当前工作区目录创建为项目，再从该项目发起评审。"
              : ack.message;
          return {
            ok: false,
            code,
            ...(message ? { message } : {}),
          };
        }
        return { ok: true, sessionId: ack.result.sessionId };
      } finally {
        lease.release();
      }
    },
    [
      agentService,
      resolveOwningProjectId,
      reviewWorkspaceId,
      stableWorkspaceIdentity,
      workspacePath,
    ],
  );

  /** 会话创建成功后登记评审记录；登记失败不回滚会话（评审本身有效，审查页可重试回填）。 */
  const registerRecord = useCallback(
    async (input: {
      sessionId: string;
      target: ReviewTarget;
      repos: Array<{ repoRoot: string; workspacePath: string; workspaceInRepoPath: string }>;
      reviewedCommitSha?: string;
      title: string;
      subtitle?: string;
      handlingMode: "fix" | "pub";
      publishMode?: "confirm" | "auto";
      crConfig?: CrConfig;
      /** v7.2：发起时选择的会话项目名（记录元信息落盘，会话 tab 分组键）。 */
      sessionProject?: string;
      /** v7.3 自动修复授权（§8.7）：记录落 autoFix=pending，评审结束后由编排派发。 */
      autoFix?: { priority?: ReviewFinding["priority"] };
      /** v7 §3.1c：origin=session 的宿主会话 id；缺省 = 对象归属。 */
      origin?: "session" | "review-center";
      originSessionId?: string;
    }): Promise<void> => {
      if (!reviewHistoryService) {
        return;
      }
      try {
        await reviewHistoryService.registerReview({
          workspacePath,
          ...(stableWorkspaceIdentity ? { workspaceIdentity: stableWorkspaceIdentity } : {}),
          sessionId: input.sessionId,
          target: input.target,
          repos: input.repos,
          ...(input.reviewedCommitSha ? { reviewedCommitSha: input.reviewedCommitSha } : {}),
          ...(input.origin !== undefined ? { origin: input.origin } : {}),
          ...(input.originSessionId !== undefined
            ? { originSessionId: input.originSessionId }
            : {}),
        });
        await reviewHistoryService.updateReviewRecordMeta({
          workspacePath,
          ...(stableWorkspaceIdentity ? { workspaceIdentity: stableWorkspaceIdentity } : {}),
          sessionId: input.sessionId,
          title: input.title,
          ...(input.subtitle !== undefined ? { subtitle: input.subtitle } : {}),
          handlingMode: input.handlingMode,
          ...(input.publishMode ? { publishMode: input.publishMode } : {}),
          ...(input.crConfig ? { runConfig: input.crConfig } : {}),
          ...(input.sessionProject ? { sessionProject: input.sessionProject } : {}),
          // v7.3：授权了自动修复的评审落 pending，评审会话结束后由编排派发（§8.7）。
          ...(input.autoFix
            ? { autoFix: { status: "pending" as const, updatedAt: Date.now() } }
            : {}),
          ...(input.autoFix?.priority !== undefined
            ? { autoFixPriority: input.autoFix.priority }
            : {}),
        });
      } catch (thrown) {
        logger.warn("[review-launch] 评审记录登记失败", {
          workspacePath,
          sessionId: input.sessionId,
          error: String(thrown),
        });
      }
    },
    [reviewHistoryService, stableWorkspaceIdentity, workspacePath],
  );

  const launch = useCallback(
    async (request: ReviewLaunchRequest): Promise<ReviewLaunchResult> => {
      if (pendingRef.current) {
        return { ok: false, code: "review_in_flight" };
      }
      if (!reviewScopeService) {
        return { ok: false, code: "review_unavailable" };
      }
      pendingRef.current = true;
      setPending(true);
      try {
        let plan: ReviewPlan;
        let recordTitle: string;
        let recordSubtitle: string | undefined;
        let reviewedCommitSha: string | undefined;

        // 远程仓库 MR 评审（S4 免 clone）：不走本地计划解析，diff 经 --repo 拉取。
        if (request.scope.kind === "external-repo") {
          if (!request.pullRequestRef || !pullRequestService) {
            return {
              ok: false,
              code: "review_invalid_request",
              message: "远程仓库评审需要 MR ref 与 PR 服务",
            };
          }
          const ref = request.pullRequestRef;
          // 身份键解析回完整 identity（含自建 hostname），host env 才能指向正确实例。
          const remoteIdentity = parseRemoteReviewRepoKey(request.scope.repoRoot) ?? {
            host: ref.host,
            owner: ref.owner,
            repo: ref.repo,
          };
          const files = await pullRequestService.getPullRequestFiles({ ref, repo: remoteIdentity });
          // patch 只用于统计事实；diff 全文不进评审输入（§12），agent 按 SKILL.md 自取。
          const additions = files.reduce(
            (sum, file) =>
              sum +
              (file.patch
                ?.split("\n")
                .filter((line) => line.startsWith("+") && !line.startsWith("+++")).length ?? 0),
            0,
          );
          const deletions = files.reduce(
            (sum, file) =>
              sum +
              (file.patch
                ?.split("\n")
                .filter((line) => line.startsWith("-") && !line.startsWith("---")).length ?? 0),
            0,
          );
          plan = buildRemoteMrPlan({
            repoRoot: request.scope.repoRoot,
            workspacePath: request.scope.workspacePath,
            ref,
            files: files.map((file) => file.path),
            additions,
            deletions,
          });
          recordTitle = `${ref.owner}/${ref.repo} #${ref.number}`;
          recordSubtitle = "远程仓库 MR 评审（免 clone）";
          reviewedCommitSha = ref.headSha;
        } else {
          // 本地计划解析（S1/S2/S6）：单项失败只标 failed，不中断整批（SCOPE-10）。
          const localScope: ReviewScope = request.scope;
          plan = await reviewScopeService.resolve({
            scope: localScope,
            ...(request.sourceId ? { sourceId: request.sourceId } : {}),
            ...(request.baseRef ? { baseRef: request.baseRef } : {}),
            ...(request.pullRequestRef ? { pullRequestRef: request.pullRequestRef } : {}),
          });
          // 零变更不空跑（SCOPE-08）：没有可评审的 diff 就不创建会话。
          if (plan.repos.length === 0) {
            return { ok: false, code: "review_no_changes" };
          }
          recordTitle = request.pullRequestRef
            ? `${request.pullRequestRef.owner}/${request.pullRequestRef.repo} #${request.pullRequestRef.number}`
            : localScope.kind === "worktree"
              ? `worktree 评审（${localScope.worktreePath}）`
              : "本地变更评审";
          recordSubtitle = request.pullRequestRef
            ? "MR 评审"
            : localScope.kind === "worktree"
              ? `分支 vs ${localScope.baseRef}（合并前质量门）`
              : undefined;
          // MR 来源的 commit 一致性校验锚点 = MR head（§9.3 校验一）。
          reviewedCommitSha = request.pullRequestRef?.headSha;
        }

        // 组装评审输入：技能指向 + 纯事实块（提示词单源在插件 SKILL.md，§12），
        // CrConfig 的技能 / 自定义提示词随后追加（§8.3）。
        const inputText = appendCrConfigToInput(buildReviewSessionInput(plan), request.crConfig);
        // cwd：受管评审目录显式下发（§7.4 白名单）——克隆产物（reviews/ 落点）与受管
        // worktree（v7 §3.1b：worktree CR 的 agent 在 worktree 内只读 diff / 修复）；
        // 常规仓库工作区保持既有行为——会话 cwd = 发起工作区，agent 经绝对路径访问目标仓库。
        const sessionCwd =
          request.sessionCwd ??
          (request.scope.kind === "worktree" ? request.scope.worktreePath : undefined);
        // v7.2 会话项目挂靠：弹窗选择了「会话项目」→ 解析项目 id 作 context；未选择 = undefined
        // （走 resolveOwningProjectId 既有推断）。记录同时落 sessionProject（会话 tab 分组键）。
        const owningProjectId =
          request.sessionProject !== undefined
            ? await resolveProjectIdByName(request.sessionProject)
            : undefined;
        const created = await createReviewSession(
          inputText,
          request.crConfig,
          sessionCwd,
          owningProjectId,
        );
        if (!created.ok) {
          return created;
        }
        logger.info("[review-launch] 评审会话已创建", {
          workspacePath,
          scope: request.scope.kind,
          sourceId: request.sourceId ?? null,
          pullRequest: request.pullRequestRef
            ? `${request.pullRequestRef.owner}/${request.pullRequestRef.repo}#${request.pullRequestRef.number}`
            : null,
          repoCount: plan.repos.length,
          sessionId: created.sessionId,
        });
        await registerRecord({
          sessionId: created.sessionId,
          target: plan.target,
          repos: plan.repos.map((repo) => ({
            repoRoot: repo.repoRoot,
            workspacePath: repo.workspacePath,
            workspaceInRepoPath: repo.workspaceInRepoPath,
          })),
          ...(reviewedCommitSha ? { reviewedCommitSha } : {}),
          title: recordTitle,
          ...(recordSubtitle !== undefined ? { subtitle: recordSubtitle } : {}),
          handlingMode: request.handlingMode,
          ...(request.publishMode ? { publishMode: request.publishMode } : {}),
          ...(request.crConfig ? { crConfig: request.crConfig } : {}),
          ...(request.sessionProject ? { sessionProject: request.sessionProject } : {}),
          ...(request.autoFix ? { autoFix: { priority: request.autoFixPriority } } : {}),
          // v7 §3.1c：会话内发起带宿主会话 id（origin=session）；菜单发起不传（对象归属）。
          ...(request.originSessionId
            ? { origin: "session" as const, originSessionId: request.originSessionId }
            : {}),
        });
        return created;
      } catch (thrown) {
        return {
          ok: false,
          code: "exception",
          message: thrown instanceof Error ? thrown.message : String(thrown),
        };
      } finally {
        pendingRef.current = false;
        setPending(false);
      }
    },
    [createReviewSession, pullRequestService, registerRecord, resolveProjectIdByName, reviewScopeService, workspacePath],
  );

  const launchExternal = useCallback(
    async (request: ExternalReviewLaunchRequest): Promise<ReviewLaunchResult> => {
      if (pendingRef.current) {
        return { ok: false, code: "review_in_flight" };
      }
      if (!pullRequestService) {
        return { ok: false, code: "review_unavailable" };
      }
      pendingRef.current = true;
      setPending(true);
      try {
        // 免 clone 取 MR 元信息 + 变更事实（--repo + host env，§6）；自建实例域名取自链接解析。
        const resolved = await pullRequestService.resolvePullRequestUrl({ url: request.url });
        const linkTarget = parseReviewUrl(request.url);
        const hostname =
          linkTarget.kind === "pull-request" &&
          linkTarget.host !== "gitlab.com" &&
          linkTarget.host !== "github.com"
            ? linkTarget.host
            : undefined;
        // Host 代克隆（§6 2026-11-30 修订）：只读评审会话不承担克隆（写盘 + 网络不进会话，
        // 三道防线才成立）；与修复链路共用 clonePullRequestWorkspace 同一落点，评审完顺手修。
        // 失败如实报错返回，用户可改选 MR评论——不静默回落免 clone 形态。
        const cloned = await pullRequestService.clonePullRequestWorkspace({
          identity: {
            host: resolved.ref.host,
            ...(hostname ? { hostname } : {}),
            owner: resolved.ref.owner,
            repo: resolved.ref.repo,
          },
          ref: resolved.ref,
        });
        const inputText = appendCrConfigToInput(
          buildExternalReviewSessionInput({
            ref: resolved.ref,
            summary: resolved.summary,
            files: resolved.files,
            workspacePath: cloned.workspacePath,
            // 远端已推进时克隆 head 新于链接解析值，评审目标以实际检出为准。
            headSha: cloned.headSha,
            ...(hostname ? { hostname } : {}),
          }),
          request.crConfig,
        );
        const created = await createReviewSession(
          inputText,
          request.crConfig,
          // §6：外部评审会话 cwd = Host 克隆检出目录（reviews/ 管理落点，Host 受控放行）；
          // 事实块声明「cwd 是已检出 MR head 的克隆目录」必须与真实 cwd 一致。
          cloned.workspacePath,
        );
        if (!created.ok) {
          return created;
        }
        // 外部评审会话仍建在当前 workspace 的连接上（会话原文可追溯）；记录 target 标 external-repo。
        const externalRoot = pullRequestRepoKey({
          host: resolved.ref.host,
          ...(hostname ? { hostname } : {}),
          owner: resolved.ref.owner,
          repo: resolved.ref.repo,
        });
        await registerRecord({
          sessionId: created.sessionId,
          target: {
            scope: { kind: "external-repo", repoRoot: externalRoot, workspacePath },
            source: { kind: "pull-request", ref: resolved.ref },
          },
          repos: [
            {
              repoRoot: externalRoot,
              workspacePath,
              workspaceInRepoPath: "",
            },
          ],
          // MR 来源的 commit 一致性校验锚点 = 实际检出的 head（§9.3 校验一）。
          reviewedCommitSha: cloned.headSha,
          title: `${resolved.ref.owner}/${resolved.ref.repo} #${resolved.ref.number}`,
          subtitle: resolved.summary.title,
          handlingMode: request.handlingMode,
          ...(request.publishMode ? { publishMode: request.publishMode } : {}),
          ...(request.crConfig ? { crConfig: request.crConfig } : {}),
        });
        return created;
      } catch (thrown) {
        return {
          ok: false,
          code: "exception",
          message: thrown instanceof Error ? thrown.message : String(thrown),
        };
      } finally {
        pendingRef.current = false;
        setPending(false);
      }
    },
    [createReviewSession, pullRequestService, registerRecord, workspacePath],
  );

  return { launch, launchExternal, pending };
}
