// adapters 层：按任务查询累计 token 消耗的唯一 hook（spec §1.10）。
// 数据源复用 IZCodeTaskService.getTaskTokenUsage（agent usage 数据库聚合，含历史任务；
// 服务端按参数内 workspace 路由，跨项目任务可用同一服务实例查询）。
// 查询范围限定调用方传入的可见行，结果缓存到组件实例；失败/无数据不阻塞列表。
import { useEffect, useRef, useState } from "react";
import { useZCodeTaskService } from "@/hooks/useZCodeTaskService.js";
import { logger } from "@/logger.js";
import { buildTaskEntityKey } from "@/lib/taskQueryCache.js";
import type { ZCodeTaskTokenUsageResult } from "@zcode/shared";

export interface TaskTokenUsageRow {
  workspacePath: string;
  workspaceIdentity?: string;
  taskId: string;
}

export function useTaskTokenUsage(
  rows: readonly TaskTokenUsageRow[],
): Record<string, ZCodeTaskTokenUsageResult | undefined> {
  // 服务实例按页面当前 workspace 解析；getTaskTokenUsage 在服务端按参数路由到任务所属 Host。
  const service = useZCodeTaskService();
  const [usageByKey, setUsageByKey] = useState<
    Record<string, ZCodeTaskTokenUsageResult | undefined>
  >({});
  const usageCacheRef = useRef<Record<string, ZCodeTaskTokenUsageResult | undefined>>({});
  const inflightRef = useRef(new Set<string>());
  // 行集合引用每次渲染不稳定，经 ref 传给查询 effect；effect 只按签名触发，读到的
  // ref 与触发帧一致（签名由同一帧 rows 派生）。
  const rowsRef = useRef(rows);

  // 行集合签名做 effect 依赖：翻页/筛选产生新行时增量查询缺失项，已有缓存不重查。
  const signature = rows
    .map((row) => `${row.taskId}:${row.workspaceIdentity ?? ""}:${row.workspacePath}`)
    .sort()
    .join("|");

  useEffect(() => {
    rowsRef.current = rows;
  });

  useEffect(() => {
    if (!service || typeof service !== "object") return;
    let cancelled = false;
    for (const task of rowsRef.current) {
      // 缓存键复用任务实体 key 约定（workspaceKey::taskId），不按路径裸拼。
      const cacheKey = buildTaskEntityKey(task);
      if (usageCacheRef.current[cacheKey] !== undefined || inflightRef.current.has(cacheKey)) {
        continue;
      }
      inflightRef.current.add(cacheKey);
      service
        .getTaskTokenUsage({
          taskId: task.taskId,
          workspacePath: task.workspacePath,
          ...(task.workspaceIdentity ? { workspaceIdentity: task.workspaceIdentity } : {}),
        })
        .then((result) => {
          if (cancelled) return;
          usageCacheRef.current[cacheKey] = result;
          setUsageByKey((previous) => ({ ...previous, [cacheKey]: result }));
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          // 查询失败落 undefined 占位，避免每次渲染重复请求；重进页面重查。
          // warn 级留痕：列表功能不受影响，但无日志时"token 不显示"无从排查。
          logger.warn("[task-lifecycle] getTaskTokenUsage failed", cacheKey, error);
          usageCacheRef.current[cacheKey] = undefined;
          setUsageByKey((previous) => ({ ...previous, [cacheKey]: undefined }));
        })
        .finally(() => {
          inflightRef.current.delete(cacheKey);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [service, signature]);

  return usageByKey;
}
