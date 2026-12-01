// AI 合并冲突的编排（docs/git/worktree.md §3.14）：隔离合并现场、AI 会话解冲突、
// 用户确认后推进目标分支。记录只在 Host 内存（同创建记录）；由 service.ts 装配。
import { randomUUID } from "node:crypto";
import type {
  CommandAck,
  CommandEnvelope,
} from "@zcode/shared/zcode-protocol-v4";
import type {
  ManagedWorktreeAiMerge,
  StartManagedWorktreeAiMergeResult,
} from "@zcode/shared";
import { isPathInside } from "@zcode/shared/managed-worktree";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import type { ManagedWorktreeServicePorts } from "#src/managed-worktree-tasks/ports.js";
import type { ManagedWorktreeWorkspace } from "./contract.js";
import { errorOf } from "#src/managed-worktree-tasks/removal.js";

const log = createServiceLogger("managed-worktree");

/** Host 发出的 AI 合并命令的 client 标识；会话归属按 workspace key 路由，与 UI 客户端无关。 */
const AI_MERGE_CLIENT_ID = "zcode-host-ai-merge";
/** 合并指令中列出的冲突文件上限，防止首条消息过长。 */
const AI_MERGE_FILES_LIMIT = 30;

interface AiMergeState {
  record: ManagedWorktreeAiMerge;
}

/** AI 会话的首条消息：冲突上下文 + 任务边界 + 用户的取舍规则（§3.14 第 3 步）。 */
export function buildAiMergePrompt(input: {
  targetBranch: string;
  bucket: string;
  conflictFiles: string[];
  prompt: string | null;
}): string {
  const files = input.conflictFiles.slice(0, AI_MERGE_FILES_LIMIT);
  const ellipsis =
    input.conflictFiles.length > AI_MERGE_FILES_LIMIT
      ? ` …（共 ${input.conflictFiles.length} 个）`
      : "";
  const rules =
    input.prompt?.trim() ||
    "按语义合并双方意图：保留双方的功能改动；同一处逻辑冲突时以目标分支为准，并在该处加一行中文注释说明取舍。";
  return [
    "你需要完成一次 git 合并的冲突解决。",
    "",
    "背景：",
    `- 目标分支：${input.targetBranch}`,
    `- 合并来源：受管 worktree ${input.bucket} 的提交`,
    "- 当前目录就是合并现场：git merge 已停在冲突状态",
    `- 冲突文件（共 ${input.conflictFiles.length} 个）：${files.join("、")}${ellipsis}`,
    "",
    "任务：",
    "1. 逐个解决冲突文件里的 <<<<<<< / ======= / >>>>>>> 标记",
    "2. 每解决一个文件就 git add 它",
    "3. 全部解决后 git commit 完成合并（保留默认合并提交信息）",
    "4. 不要 push；除解决冲突外不要改动其他文件",
    "",
    "解决规则：",
    rules,
  ].join("\n");
}

interface WorktreeAiMergeDeps {
  ports: ManagedWorktreeServicePorts;
  requireProject(
    projectId: string,
  ): Promise<{ id: string; roots: ReadonlyArray<{ rootPath: string }> }>;
}

export function createWorktreeAiMerge(deps: WorktreeAiMergeDeps) {
  const aiMerges = new Map<string, AiMergeState>();

  function snapshot(): ManagedWorktreeAiMerge[] {
    return [...aiMerges.values()].map((state) => state.record);
  }

  /** 带现场实时状态的记录（§3.14 状态卡）：conflicted / committed / missing。 */
  async function snapshotWithScene(): Promise<ManagedWorktreeAiMerge[]> {
    const records: ManagedWorktreeAiMerge[] = [];
    for (const state of aiMerges.values()) {
      const scene = await deps.ports.git.readMergeSceneState({
        worktreePath: state.record.mergeWorktreePath,
      });
      const phase: ManagedWorktreeAiMerge["scenePhase"] = !scene
        ? "missing"
        : scene.merging
          ? "conflicted"
          : "committed";
      records.push({ ...state.record, scenePhase: phase });
    }
    return records;
  }

  /** 创建失败或放弃时清理现场：AI 合并现场不是用户数据，强制删除零残留（§3.14）。 */
  async function discardScene(mergeWorktreePath: string): Promise<void> {
    const removed = await deps.ports.git
      .remove({ path: mergeWorktreePath, force: true })
      .catch(() => null);
    if (!removed || !removed.ok) {
      log.warn(undefined, "AI 合并现场清理失败（目录保留，可手动删除）", { mergeWorktreePath });
    }
  }

  async function startAiMerge(params: {
    workspacePath: string;
    workspaceIdentity?: string;
    projectId: string;
    worktreePath: string;
    targetBranch: string;
    prompt?: string | null;
  }): Promise<StartManagedWorktreeAiMergeResult> {
    const project = await deps.requireProject(params.projectId);
    const managed = await deps.ports.git.resolveManagedWorktree(params.worktreePath);
    // 与删除/合并同一归属检查：不能借本项目入口操作其他仓库的目录。
    if (!managed || !project.roots.some((root) => isPathInside(managed.sourceRoot, root.rootPath)))
      return { ok: false, error: errorOf("not-managed") };
    // 同一项目一次只允许一个进行中的 AI 合并（§3.14）：现场与目标分支都是独占资源。
    if (snapshot().some((record) => record.projectId === params.projectId)) {
      return { ok: false, error: errorOf("worktree-in-use", "ai-merge") };
    }
    // 合并现场从目标分支检出：目标必须存在且未被主 checkout 以外的 worktree 检出。
    const targets = await deps.ports.git.listMergeTargetBranches({
      sourcePath: managed.sourceRoot,
    });
    const target = targets?.find((item) => item.branch === params.targetBranch);
    if (!target) {
      return { ok: false, error: errorOf("git-failed", `branch not found: ${params.targetBranch}`) };
    }
    if (target.checkedOutPath && !target.isMainCheckout) {
      return { ok: false, error: errorOf("merge-branch-checked-out", target.checkedOutPath) };
    }

    const created = await deps.ports.git.create({
      sourcePath: managed.sourceRoot,
      startRef: params.targetBranch,
    });
    if (!created.ok) return { ok: false, error: created.error };
    const mergeWorktreePath = created.worktree.path;

    const conflicted = await deps.ports.git.startConflictedMerge({
      mergeWorktreePath,
      sourceWorktreePath: params.worktreePath,
    });
    if (!conflicted.ok) {
      await discardScene(mergeWorktreePath);
      return { ok: false, error: conflicted.error };
    }

    const id = randomUUID();
    const sessionId = `sess_${randomUUID()}`;
    const record: ManagedWorktreeAiMerge = {
      id,
      projectId: params.projectId,
      sourceWorktreePath: managed.worktreeRoot,
      targetBranch: params.targetBranch,
      mergeWorktreePath,
      sessionId,
      prompt: params.prompt?.trim() || null,
      createdAt: Date.now(),
      // 现场刚制造：有冲突即 conflicted；竞态无冲突时 merge 已完成（committed）。
      scenePhase: conflicted.conflictFiles.length > 0 ? "conflicted" : "committed",
    };
    if (conflicted.conflictFiles.length > 0) {
      // AI 会话（§3.14 第 3 步）：先写任务行再发 createSession，与 startSession 同一顺序
      // （I5 行集合由 app 库决定）。
      const repository = await deps.ports.repository();
      const workspace: ManagedWorktreeWorkspace = {
        workspacePath: params.workspacePath,
        ...(params.workspaceIdentity ? { workspaceIdentity: params.workspaceIdentity } : {}),
      };
      repository.reserveCreatedTask({
        task: {
          workspacePath: params.workspacePath,
          ...(params.workspaceIdentity ? { workspaceIdentity: params.workspaceIdentity } : {}),
          taskId: sessionId,
        },
        projectId: params.projectId,
        cwd: created.cwd,
        worktreeRoot: mergeWorktreePath,
      });
      const prompt = buildAiMergePrompt({
        targetBranch: params.targetBranch,
        bucket: created.worktree.bucket,
        conflictFiles: conflicted.conflictFiles,
        prompt: record.prompt,
      });
      const envelope: CommandEnvelope = {
        commandId: randomUUID(),
        clientId: AI_MERGE_CLIENT_ID,
        sessionId: null,
        type: "createSession",
        payload: {
          workspaceId: params.workspacePath,
          sessionId,
          cwd: created.cwd,
          firstInput: { text: prompt },
        },
        issuedAt: Date.now(),
      };
      const ack: CommandAck = await deps.ports.agent.sendCommand({
        ...workspace,
        projectId: params.projectId,
        envelope,
      });
      if (ack.status !== "accepted" && ack.status !== "duplicate") {
        await discardScene(mergeWorktreePath);
        return { ok: false, error: errorOf("session-failed", ack.reasonCode ?? ack.status) };
      }
    }
    aiMerges.set(id, { record });
    log.info(undefined, "AI 合并现场已创建", {
      id,
      targetBranch: params.targetBranch,
      scene: mergeWorktreePath,
      conflicts: conflicted.conflictFiles.length,
    });
    return { ok: true, aiMerge: record };
  }

  async function finalizeAiMerge(params: {
    projectId: string;
    aiMergeId: string;
  }) {
    const state = aiMerges.get(params.aiMergeId);
    if (!state || state.record.projectId !== params.projectId) {
      return { ok: false as const, error: errorOf("not-managed") };
    }
    // 「完成合入」的前置：现场不再处于冲突态（AI 已把 merge 提交完成）。
    const scene = await deps.ports.git.readMergeSceneState({
      worktreePath: state.record.mergeWorktreePath,
    });
    if (!scene) return { ok: false as const, error: errorOf("not-managed") };
    if (scene.merging) {
      return {
        ok: false as const,
        error: errorOf("merge-conflict", "AI 尚未完成冲突解决，合并仍处于冲突状态"),
      };
    }
    const applied = await deps.ports.git.applyMergeScene({
      sourcePath: state.record.mergeWorktreePath,
      mergeWorktreePath: state.record.mergeWorktreePath,
      targetBranch: state.record.targetBranch,
    });
    if (!applied.ok) return applied;
    aiMerges.delete(params.aiMergeId);
    // 现场推进目标分支成功后再删现场；删除被拒只保留目录（可手动删），不影响合入结果。
    const removed = await deps.ports.git
      .remove({ path: state.record.mergeWorktreePath })
      .catch(() => null);
    if (!removed || !removed.ok) {
      log.warn(undefined, "AI 合并现场删除被拒（已合入，目录保留）", {
        scene: state.record.mergeWorktreePath,
      });
    }
    await deps.ports.afterChange?.();
    return applied;
  }

  return { aiMerges, startAiMerge, finalizeAiMerge, snapshot, snapshotWithScene };
}
