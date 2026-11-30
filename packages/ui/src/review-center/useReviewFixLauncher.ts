// 修复会话发起编排（docs/git/code-review-menu-design.md §8.4）。
//
// 修复走普通权限会话（与只读评审隔离，D6）：新建会话 + 首条输入 = 结构化问题清单
// （findingId / discussionId + 文件行号 + 方案 + 用户补充），不携带旧评审对话原文。
// 修复只落本地工作区，不 push / merge / 建 MR；执行推进到 fixing，
// 待确认由懒推进（useReviewCenter.advanceFixProgress）在详情打开时接手。
import { useCallback, useRef, useState } from "react";
import { createCommandEnvelope } from "@/v4/commandFactory.js";
import {
  acquireWorkspaceConnection,
  type WorkspaceConnectionAgentService,
} from "@/v4/workspaceConnectionRegistry.js";
import { logger } from "@/logger.js";

export interface FixTaskInput {
  /** 修复目标 id：findingId 或 Git 评论 discussionId。 */
  targetId: string;
  /** 展示用位置（文件:行 或 PR 级）。 */
  location: string;
  title: string;
  detail: string;
  /** 已确认执行的修复方案（出方案弹层编辑后的最终文本）。 */
  fixPlan: string;
  /** 用户补充 / 修改要求（PLAN-EDIT-01）。 */
  userNote?: string;
}

export interface FixLaunchRequest {
  /** 修复会话的 cwd（按仓库拆会话的仓库工作区，D7）。 */
  workspacePath: string;
  /** 输入头：说明修复对象来源（发现项 / Git 评论）。 */
  headline: string;
  tasks: FixTaskInput[];
}

interface UseReviewFixLauncherResult {
  launchFix: (
    request: FixLaunchRequest,
  ) => Promise<{ ok: true; sessionId: string } | { ok: false; message: string }>;
  pending: boolean;
}

/** 修复会话输入：结构化问题清单（§8.4），上下文经记录传递而非旧对话。 */
function buildFixSessionInput(request: FixLaunchRequest): string {
  const sections = request.tasks.map((task, index) =>
    [
      `### 问题 ${index + 1}（id: ${task.targetId}）`,
      `- 位置：${task.location}`,
      `- 标题：${task.title}`,
      `- 说明：${task.detail}`,
      `- 修复方案（按此执行）：\n${task.fixPlan}`,
      task.userNote ? `- 用户补充要求：${task.userNote}` : "",
    ]
      .filter((line) => line.length > 0)
      .join("\n"),
  );
  return [
    `# 修复任务：${request.headline}`,
    "",
    "修复下列问题。只修改本地工作区文件，不要 git commit / push，不要创建 MR，不要发布任何平台评论。",
    "修复完成后，用一段话总结每个问题的实际改法（作为修复方案落地依据）。",
    "",
    ...sections,
  ].join("\n");
}

/** 修复会话在当前 workspace 连接上创建（与评审会话同一连接口径）。 */
export function useReviewFixLauncher(params: {
  agentService: WorkspaceConnectionAgentService;
  workspacePath: string;
  workspaceIdentity?: string;
}): UseReviewFixLauncherResult {
  const { agentService, workspacePath, workspaceIdentity } = params;
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const stableIdentity = workspaceIdentity?.trim() || undefined;

  const launchFix = useCallback<UseReviewFixLauncherResult["launchFix"]>(
    async (request) => {
      if (pendingRef.current) {
        return { ok: false, message: "已有修复会话在创建中" };
      }
      pendingRef.current = true;
      setPending(true);
      try {
        const lease = acquireWorkspaceConnection(
          {
            workspacePath,
            ...(stableIdentity ? { workspaceIdentity: stableIdentity } : {}),
          },
          agentService,
        );
        try {
          const ack = await lease.transport.sendCommand(
            createCommandEnvelope({
              type: "createSession",
              payload: {
                // workspaceId 与 conversation 连接口径一致：identity 优先（§13 隔离键）。
                workspaceId: stableIdentity ?? workspacePath,
                // 修复 cwd 不在此下发：createSession.cwd 是 Host-only 字段，仓库工作区（用户
                // 目录）无 Host 受控放行通道（§7.4 2026-11-30 修订，仅 reviews/ 落点放行）；
                // 会话 cwd 保持发起工作区，修复输入给出目标仓库绝对路径，agent 跨目录写。
                firstInput: { text: buildFixSessionInput(request) },
              },
              sessionId: null,
            }),
          );
          if (ack.status !== "accepted" || ack.result?.type !== "createSession") {
            logger.warn("[review-fix] 修复会话创建被拒", {
              status: ack.status,
              reasonCode: ack.reasonCode ?? null,
            });
            return {
              ok: false,
              message: ack.message ?? ack.reasonCode ?? ack.status,
            };
          }
          logger.info("[review-fix] 修复会话已创建", {
            workspacePath: request.workspacePath,
            taskCount: request.tasks.length,
            sessionId: ack.result.sessionId,
          });
          return { ok: true, sessionId: ack.result.sessionId };
        } finally {
          lease.release();
        }
      } catch (thrown) {
        return {
          ok: false,
          message: thrown instanceof Error ? thrown.message : String(thrown),
        };
      } finally {
        pendingRef.current = false;
        setPending(false);
      }
    },
    [agentService, stableIdentity, workspacePath],
  );

  return { launchFix, pending };
}
