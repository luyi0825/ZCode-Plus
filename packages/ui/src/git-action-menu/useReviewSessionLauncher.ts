// 评审会话发起编排（docs/git/code-review-menu-design.md §8.1）。
//
// 复用「提升为全局工作流」的 createSession(firstInput) 模式：GUI 建一个新会话、首条用户消息
// 自动发送（要么整体接受要么被拒，没有「会话建了、消息没发」的中间态）。评审会话按设计是
// 后台运行：accepted 后不切换前台，用户从任务列表进入查看进度。
//
// shortcut: 只读强制目前只有 prompt 一道防线（REVIEW_SYSTEM_PROMPT 并入首条输入）；
// v4 createSession 命令 payload 尚不支持 toolDenylist / Bash 只读策略下发，工具面收口
// 等 §6.4 会话创建编排层落地后补齐。
import { useCallback, useRef, useState } from "react";
// 服务面与请求类型源都在本模块 contract 层（ui 层不直接依赖 services 实现）。
import {
  REVIEW_SYSTEM_PROMPT,
  buildReviewSessionInput,
  type IReviewHistoryService,
  type IReviewScopeService,
  type ReviewLaunchRequest,
  type ReviewTarget,
} from "./contract.js";
import { createCommandEnvelope } from "@/v4/commandFactory.js";
import {
  acquireWorkspaceConnection,
  type WorkspaceConnectionAgentService,
} from "@/v4/workspaceConnectionRegistry.js";
import { logger } from "@/logger.js";

export type ReviewLaunchResult =
  | { ok: true; sessionId: string }
  | { ok: false; code: string; message?: string };

interface UseReviewSessionLauncherParams {
  /** 旧 Host / 远端 scope 不提供评审服务；缺失时发起直接失败（fail-fast，不静默）。 */
  reviewScopeService: IReviewScopeService | undefined;
  /** 评审历史服务：会话创建成功后登记记录，审查页据此列出。 */
  reviewHistoryService?: IReviewHistoryService;
  /** 当前 workspace 的 agent 连接载体；与会话体系同一连接口径。 */
  agentService: WorkspaceConnectionAgentService;
  workspacePath: string;
  workspaceIdentity?: string;
}

interface UseReviewSessionLauncherResult {
  launch: (request: ReviewLaunchRequest) => Promise<ReviewLaunchResult>;
  /** 正在解析计划 / 创建会话：菜单项禁用，防重复发起。 */
  pending: boolean;
}

/**
 * workspaceId 与 conversation 连接口径一致：identity 优先，否则路径
 * （与 launchWorkspaceId 同一规则，见 useSavedWorkflowLauncher.ts）。
 */
function reviewWorkspaceId(workspacePath: string, workspaceIdentity?: string): string {
  return workspaceIdentity ?? workspacePath;
}

export function useReviewSessionLauncher(
  params: UseReviewSessionLauncherParams,
): UseReviewSessionLauncherResult {
  const { reviewScopeService, reviewHistoryService, agentService, workspacePath, workspaceIdentity } =
    params;
  const [pending, setPending] = useState(false);
  // 同一帧内防重入的同步事实源（setPending 异步，单靠 state 挡不住双击）。
  const pendingRef = useRef(false);
  // identity 只 trim 一次，连接 scope 与 workspaceId 共用同一口径。
  const stableWorkspaceIdentity = workspaceIdentity?.trim() || undefined;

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
        // 1. 解析评审计划：单仓库 diff 失败只标 failed，不中断整批（SCOPE-10）。
        const plan = await reviewScopeService.resolve({
          scope: request.scope,
          sourceId: request.sourceId,
        });
        // 零变更不空跑（SCOPE-08）：没有可评审的 diff 就不创建会话。
        if (plan.repos.length === 0) {
          return { ok: false, code: "review_no_changes" };
        }

        // 2. 组装评审输入：system prompt 并入正文（v4 createSession 无独立 systemPrompt 字段）。
        const inputText = [REVIEW_SYSTEM_PROMPT, buildReviewSessionInput(plan)].join("\n\n");

        // 3. 复用当前 workspace 的会话连接创建后台评审会话（§8.1：不切前台）。
        const lease = acquireWorkspaceConnection(
          {
            workspacePath,
            ...(stableWorkspaceIdentity ? { workspaceIdentity: stableWorkspaceIdentity } : {}),
          },
          agentService,
        );
        try {
          const ack = await lease.transport.sendCommand(
            createCommandEnvelope({
              type: "createSession",
              payload: {
                workspaceId: reviewWorkspaceId(workspacePath, stableWorkspaceIdentity),
                firstInput: { text: inputText },
              },
              sessionId: null,
            }),
          );
          if (ack.status !== "accepted" || ack.result?.type !== "createSession") {
            logger.warn("[review-launch] createSession(firstInput) 被拒", {
              workspacePath,
              scope: request.scope.kind,
              sourceId: request.sourceId,
              status: ack.status,
              reasonCode: ack.reasonCode ?? null,
            });
            return {
              ok: false,
              code: ack.reasonCode ?? ack.status,
              ...(ack.message ? { message: ack.message } : {}),
            };
          }
          logger.info("[review-launch] 评审会话已创建", {
            workspacePath,
            scope: request.scope.kind,
            sourceId: request.sourceId,
            repoCount: plan.repos.length,
            sessionId: ack.result.sessionId,
          });
          // 登记评审记录：审查页（左上角「审查」）据此列出本次评审与发现项。
          if (reviewHistoryService) {
            const target: ReviewTarget = {
              scope: request.scope,
              source: { kind: "diff", sourceId: request.sourceId },
            };
            try {
              await reviewHistoryService.registerReview({
                workspacePath,
                ...(stableWorkspaceIdentity
                  ? { workspaceIdentity: stableWorkspaceIdentity }
                  : {}),
                sessionId: ack.result.sessionId,
                target,
                repos: plan.repos.map((repo) => ({
                  repoRoot: repo.repoRoot,
                  workspacePath: repo.workspacePath,
                  workspaceInRepoPath: repo.workspaceInRepoPath,
                })),
              });
            } catch (thrown) {
              // 登记失败不回滚已创建的评审会话：评审本身有效，审查页可手动重试回填。
              logger.warn("[review-launch] 评审记录登记失败", {
                workspacePath,
                sessionId: ack.result.sessionId,
                error: String(thrown),
              });
            }
          }
          return { ok: true, sessionId: ack.result.sessionId };
        } finally {
          lease.release();
        }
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
    [agentService, reviewHistoryService, reviewScopeService, stableWorkspaceIdentity, workspacePath],
  );

  return { launch, pending };
}
