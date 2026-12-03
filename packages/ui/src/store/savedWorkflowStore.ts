// 已保存工作流中枢的读缓存。
// 按 workspaceKey 分片；磁盘仍是唯一权威（不变式 2）——缓存只服务同一页内的重渲染，
// 变更后一律 `bypass` 刷新（skillStore 的同一条教训：复用 in-flight Promise 会拿到旧扫描）。
import { create } from "zustand";
import {
  resolveWorkspaceKey,
  type ZCodeSavedWorkflowEntry,
  type ZCodeSavedWorkflowInvalidEntry,
  type ZCodeSavedWorkflowRun,
  type ZCodeWorkflowsListResult,
} from "@zcode/shared";
import type { IZCodeAgentService, ZCodeAgentSavedWorkflowTarget } from "@zcode/services";
import { logger } from "@/logger.js";
import { useWorkflowRunSavedStore } from "@/store/workflowRunSavedStore.js";

/** 一页里最多拉多少条 run 来算「上次运行」；一个项目的活跃工作流很少超过这个数。 */
const SAVED_WORKFLOW_RUNS_PAGE = 50;

/**
 * 声明输出需要：useSavedWorkflowGlobalGroup 的返回类型引用它，tsc -d 要求可命名；
 * knip 看不到这种用法，故标 public。
 * @public
 */
export interface SavedWorkflowWorkspaceState {
  entries: ZCodeSavedWorkflowEntry[];
  invalid: ZCodeSavedWorkflowInvalidEntry[];
  runs: ZCodeSavedWorkflowRun[];
  /** 扫过的目录（本地绝对路径），全局组据此 watch；未加载或列表未回时为 null。 */
  dir: string | null;
  loading: boolean;
  loaded: boolean;
  error: string | null;
  /** 列表调用的 JSON-RPC 错误码（有则填）；全局组用 -32602 区分「旧 agent 不支持」与其他错误。 */
  errorCode: number | null;
}

const EMPTY_SAVED_WORKFLOW_STATE: SavedWorkflowWorkspaceState = {
  entries: [],
  invalid: [],
  runs: [],
  dir: null,
  loading: false,
  loaded: false,
  error: null,
  errorCode: null,
};

interface SavedWorkflowStoreState {
  byWorkspaceKey: Record<string, SavedWorkflowWorkspaceState>;
  load: (
    target: ZCodeAgentSavedWorkflowTarget,
    agentService: IZCodeAgentService,
    options?: { bypassCache?: boolean },
  ) => Promise<void>;
}

const inFlight = new Map<string, Promise<void>>();

/**
 * 读缓存的分片键：全局档（`scope:"global"` 且不带 workspace）
 * 用固定键 `"global"`——它跨项目、由 services 自选载体，不该与任何项目的 workspaceKey 混淆；
 * 项目档仍按 `resolveWorkspaceKey` 分片。
 */
function savedWorkflowStoreKey(target: ZCodeAgentSavedWorkflowTarget): string {
  if (target.scope === "global" && !target.workspacePath) return "global";
  return resolveWorkspaceKey({
    workspacePath: target.workspacePath ?? "",
    ...(target.workspaceIdentity ? { workspaceIdentity: target.workspaceIdentity } : {}),
  });
}

/** 从抛出的错误里取 JSON-RPC code（ChannelClient 保留 error.code）；取不到回 null。 */
function extractErrorCode(error: unknown): number | null {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "number" ? code : null;
}

async function fetchWorkspace(
  target: ZCodeAgentSavedWorkflowTarget,
  agentService: IZCodeAgentService,
): Promise<{ list: ZCodeWorkflowsListResult; runs: ZCodeSavedWorkflowRun[] }> {
  // 列表与运行历史并行；运行历史失败不拖垮列表（journal 缺席时中枢照常能看、能管）。
  const [list, runs] = await Promise.all([
    agentService.listSavedWorkflows(target),
    agentService
      .listSavedWorkflowRuns({ ...target, limit: SAVED_WORKFLOW_RUNS_PAGE })
      .then((result) => result.runs)
      .catch((error: unknown) => {
        logger.warn("[savedWorkflowStore] 拉取运行历史失败，按无记录处理", {
          error: error instanceof Error ? error.message : String(error),
        });
        return [] as ZCodeSavedWorkflowRun[];
      }),
  ]);
  return { list, runs };
}

export const useSavedWorkflowStore = create<SavedWorkflowStoreState>((set) => ({
  byWorkspaceKey: {},
  async load(target, agentService, options = {}) {
    const key = savedWorkflowStoreKey(target);
    if (!options.bypassCache) {
      const current = inFlight.get(key);
      if (current) return current;
    }
    set((state) => ({
      byWorkspaceKey: {
        ...state.byWorkspaceKey,
        [key]: { ...(state.byWorkspaceKey[key] ?? EMPTY_SAVED_WORKFLOW_STATE), loading: true },
      },
    }));
    const request = fetchWorkspace(target, agentService)
      .then(({ list, runs }) => {
        // 中枢刚看过磁盘：把完成卡那张「这次 run 存成了哪个工作流」的读缓存一并作废
        // （docs/dynamic-workflow/transcript-and-notifications.md「Which workflow a run is saved as」）。
        // 中枢里的删除 / 移动 / 改元数据都以一次刷新收尾，这一行让那些动作也走到对话里的卡片上。
        useWorkflowRunSavedStore.getState().invalidate();
        set((state) => ({
          byWorkspaceKey: {
            ...state.byWorkspaceKey,
            [key]: {
              entries: list.workflows,
              invalid: list.invalid,
              runs,
              dir: list.dir,
              loading: false,
              loaded: true,
              error: null,
              errorCode: null,
            },
          },
        }));
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        logger.warn("[savedWorkflowStore] 拉取已保存工作流失败", { error: message });
        set((state) => ({
          byWorkspaceKey: {
            ...state.byWorkspaceKey,
            [key]: {
              ...(state.byWorkspaceKey[key] ?? EMPTY_SAVED_WORKFLOW_STATE),
              loading: false,
              loaded: true,
              error: message,
              errorCode: extractErrorCode(error),
            },
          },
        }));
      })
      .finally(() => {
        if (inFlight.get(key) === request) inFlight.delete(key);
      });
    inFlight.set(key, request);
    return request;
  },
}));

// 声明式格式扩展名：坏文件没有 kind，只能按落点扩展名归类（与 CLI 侧
// SAVED_WORKFLOW_DECLARATIVE_FILE_EXTENSION 同值；UI 不引 CLI 契约，沿用字面量）。
const DECLARATIVE_WORKFLOW_EXTENSION = ".workflow.yaml";

/**
 * 按 kind 把同一份缓存投影成「脚本档 / 声明式档」两个视图（docs/declarative-workflows.md
 * 「独立菜单」）。原「工作流」中枢读脚本视图（== HEAD：当时后端只枚举 .dwf.ts），
 * 「工作流plus」读声明式视图。两者同源同缓存，不另建加载路径。
 *
 * 投影必须保持引用稳定：useSyncExternalStore 的 getSnapshot 每次返回新对象会触发
 * 重渲染循环。源 state 对象在两次 load 之间不变，故用 WeakMap 按源对象 memo，
 * 同一源对象只算一次，load 产生新源对象时自然重算。
 */
const projectionCache = new WeakMap<
  SavedWorkflowWorkspaceState,
  { script: SavedWorkflowWorkspaceState; declarative: SavedWorkflowWorkspaceState }
>();

function projectByKind(state: SavedWorkflowWorkspaceState): {
  script: SavedWorkflowWorkspaceState;
  declarative: SavedWorkflowWorkspaceState;
} {
  const cached = projectionCache.get(state);
  if (cached) return cached;
  const isDeclarativeEntry = (entry: ZCodeSavedWorkflowEntry) => entry.kind === "declarative";
  const isDeclarativeInvalid = (invalid: ZCodeSavedWorkflowInvalidEntry) =>
    invalid.path.endsWith(DECLARATIVE_WORKFLOW_EXTENSION);
  const projected = {
    script: {
      ...state,
      entries: state.entries.filter((entry) => !isDeclarativeEntry(entry)),
      invalid: state.invalid.filter((invalid) => !isDeclarativeInvalid(invalid)),
    },
    declarative: {
      ...state,
      entries: state.entries.filter(isDeclarativeEntry),
      invalid: state.invalid.filter(isDeclarativeInvalid),
    },
  };
  projectionCache.set(state, projected);
  return projected;
}

export function selectSavedWorkflowState(
  state: SavedWorkflowStoreState,
  target: ZCodeAgentSavedWorkflowTarget | null,
): SavedWorkflowWorkspaceState {
  if (!target) return EMPTY_SAVED_WORKFLOW_STATE;
  const raw = state.byWorkspaceKey[savedWorkflowStoreKey(target)] ?? EMPTY_SAVED_WORKFLOW_STATE;
  return projectByKind(raw).script;
}

/** 「工作流plus」专用：只投影声明式档（kind === "declarative"）。 */
export function selectDeclarativeWorkflowState(
  state: SavedWorkflowStoreState,
  target: ZCodeAgentSavedWorkflowTarget | null,
): SavedWorkflowWorkspaceState {
  if (!target) return EMPTY_SAVED_WORKFLOW_STATE;
  const raw = state.byWorkspaceKey[savedWorkflowStoreKey(target)] ?? EMPTY_SAVED_WORKFLOW_STATE;
  return projectByKind(raw).declarative;
}

/** 测试用：清掉 in-flight 去重表。 */
export function resetSavedWorkflowStoreForTests(): void {
  inFlight.clear();
  useSavedWorkflowStore.setState({ byWorkspaceKey: {} });
}
