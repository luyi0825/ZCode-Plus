import { createRoot } from "react-dom/client";
import type { WorkflowCausalityGraphData } from "@/components/workflow-graph/types.js";
import type { WorkflowRunState } from "@zcode/shared/zcode-protocol-v4";
import type { WorkflowRunCardSummary } from "@/ToolCallBlocks/fileSummaryTypes.js";
import { WorkflowRunDigest } from "@/components/workflow-timeline/WorkflowRunDigest.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import "@/styles.css";

/**
 * 会话内运行卡（纵向阶段清单）的浏览器验收夹具。
 *
 * 三张卡：5 阶段（Code-Review-Flow 的形态，前三步并行，执行者行带模型与耗时）、12 阶段
 * 发布管线（窗口化：8 个更早阶段折叠成一行，当前并行组 + 前后各一组可见；回归验证 4 路
 * 执行者走 +n 门），以及阶段名与执行者同名的 test 卡。名字、模型与耗时都取自
 * 声明式工作流的真实形态，不用「代理 N」占位。不依赖宿主、store 或服务。
 */

const params = new URLSearchParams(location.search);
const locale = params.get("locale") === "en-US" ? "en-US" : "zh-CN";
localStorage.setItem("zcode-locale-preference", locale);
document.documentElement.className =
  params.get("theme") === "light" ? "theme-zai-light" : "theme-zai-dark dark";

interface PhaseSpec {
  name: string;
  alongside?: string[];
  extraLanes?: number;
  /** 第一条 agent 车道的名字；默认「代理 n」。同名演示里与阶段名相同。 */
  laneName?: string;
  /** 第一条 actor 的模型规范串（模拟 persona 点名模型）。 */
  model?: string;
  /** 第一条节点收到的任务头（模拟 node-queued 的 instructionsHead）。 */
  task?: string;
  /** 已完成节点的执行时长（毫秒）；夹具据此落 startedAt / settledAt，与真实投影同一读法。 */
  durationMs?: number;
  /** 运行中节点已经跑了多久（毫秒）；只落 startedAt，耗时由卡片每秒走表。 */
  runningForMs?: number;
}

function laneLabel(phase: PhaseSpec, laneIndex: number): string {
  // 声明式工作流的执行者就是步骤本身：第一条车道用阶段名，并行的多路执行者按 B/C/D 接在后面。
  const base = phase.laneName ?? phase.name;
  return laneIndex === 0 ? base : `${base} ${String.fromCharCode(64 + laneIndex + 1)}`;
}

function buildGraph(spec: PhaseSpec[]): WorkflowCausalityGraphData {
  const phases = spec.map((phase, index) => ({
    id: `phase#${index}`,
    name: phase.name,
    ...(phase.alongside === undefined ? {} : { alongside: phase.alongside }),
  }));
  const lanes: { id: string; name: string }[] = [];
  const steps: {
    id: string;
    kind: "ask";
    label: string;
    lane: string;
    phase: string;
  }[] = [];
  const participants: { id: string; phase: string; lane: string; steps: string[] }[] = [];
  spec.forEach((phase, index) => {
    const count = 1 + (phase.extraLanes ?? 0);
    for (let laneIndex = 0; laneIndex < count; laneIndex += 1) {
      const lane = `actor#${index}-${laneIndex}`;
      const step = `ask#${index}-${laneIndex}`;
      lanes.push({ id: lane, name: laneLabel(phase, laneIndex) });
      steps.push({
        id: step,
        kind: "ask",
        label: `step ${index + 1}`,
        lane,
        phase: `phase#${index}`,
      });
      participants.push({
        id: `phase#${index}:${lane}`,
        phase: `phase#${index}`,
        lane,
        steps: [step],
      });
    }
  });
  const phaseEdges = spec.slice(1).map((_, index) => ({
    from: `phase#${index}`,
    to: `phase#${index + 1}`,
  }));
  return {
    steps,
    lanes,
    participants,
    handoffs: [],
    phases,
    phaseEdges,
  } as WorkflowCausalityGraphData;
}

function buildRun(
  spec: PhaseSpec[],
  statuses: ("done" | "running" | "pending")[],
  options: { runId?: string; spentTokens?: number; subagentModel?: string } = {},
): WorkflowRunState {
  const actors: WorkflowRunState["actors"] = [];
  const nodes: NonNullable<WorkflowRunState["nodes"]> = [];
  const now = Date.now();
  spec.forEach((phase, index) => {
    const count = 1 + (phase.extraLanes ?? 0);
    for (let laneIndex = 0; laneIndex < count; laneIndex += 1) {
      const lane = `actor#${index}-${laneIndex}`;
      const step = `ask#${index}-${laneIndex}`;
      const status = statuses[index]!;
      actors.push({
        siteId: lane,
        ordinal: 1,
        name: laneLabel(phase, laneIndex),
        sessionId: `session#${index}-${laneIndex}`,
        status: status === "done" ? "completed" : status === "running" ? "running" : "waiting",
        ...(laneIndex === 0 && phase.model !== undefined ? { model: phase.model } : {}),
      });
      if (status !== "pending") {
        nodes.push({
          siteId: step,
          ordinal: 1,
          kind: "ask",
          phase: status === "done" ? "settled" : "executing",
          ...(status === "done" ? { outcome: "ok" as const } : {}),
          ...(laneIndex === 0 && phase.task !== undefined ? { instructionsHead: phase.task } : {}),
          // 真实投影里这两个戳来自 node-dispatched / node-settled 的会话事件时刻；
          // 夹具用固定的「一分钟前」把耗时钉成可断言的值。并行多路执行者错开 3s 起跑，
          // 耗时才会一行一个样，而不是四行同一个数。
          ...(laneIndex === 0 && status === "done" && phase.durationMs !== undefined
            ? {
                startedAt: now - 60_000 - phase.durationMs,
                settledAt: now - 60_000,
              }
            : {}),
          ...(status === "running" && phase.runningForMs !== undefined
            ? { startedAt: now - phase.runningForMs - laneIndex * 3_000 }
            : {}),
          actorSiteId: lane,
          actorOrdinal: 1,
        });
      }
    }
  });
  return {
    runId: options.runId ?? "run#acceptance",
    toolCallId: "tool#acceptance",
    status: "running",
    usage: { spentTokens: options.spentTokens ?? 0, nodesUsed: nodes.length },
    ...(options.subagentModel === undefined ? {} : { subagentModel: options.subagentModel }),
    actors,
    nodes,
    lastEventSequence: 1,
  };
}

function summary(run: WorkflowRunState, name: string): WorkflowRunCardSummary {
  return {
    runId: run.runId,
    toolCallId: run.toolCallId,
    status: run.status,
    nodesSettled: run.nodes.filter((node) => node.phase === "settled").length,
    nodesTotal: run.nodes.length,
    run,
    name,
  } as WorkflowRunCardSummary;
}

// 声明式工作流的执行者就是步骤本身（Code-Review-Flow 的真实形态）：执行者名 = 阶段名，
// 第一路点了自己的模型，其余两路跟随会话模型；运行中的三路各跑了不一样久。
const smallSpec: PhaseSpec[] = [
  {
    name: "通过orc进行CR",
    alongside: ["phase#1", "phase#2"],
    model: "new-provider/zhipuai/glm-5.3-flash$max",
    runningForMs: 320_000,
  },
  { name: "调用链路CR", alongside: ["phase#2"], runningForMs: 65_000 },
  { name: "代码规范CR", runningForMs: 47_000 },
  { name: "CR问题评估" },
  { name: "CR问题记录" },
];
const smallGraph = buildGraph(smallSpec);
const smallStatuses: ("done" | "running" | "pending")[] = [
  "running",
  "running",
  "running",
  "pending",
  "pending",
];
const smallRun = buildRun(smallSpec, smallStatuses);

// 长流程演示用一条真实的发布管线：前 9 站已完成（各有耗时）、回归验证 4 路并行、
// 性能压测随行、发布上线待开始；整条 run 跑在一个指定的子代理模型上。
const LONG_PHASE_NAMES = [
  "需求确认",
  "方案设计",
  "代码实现",
  "单元测试",
  "静态检查",
  "构建打包",
  "部署预发",
  "冒烟测试",
  "集成测试",
  "回归验证",
  "性能压测",
  "发布上线",
];
const longSpec: PhaseSpec[] = Array.from({ length: 12 }, (_, index) => ({
  name: LONG_PHASE_NAMES[index]!,
  durationMs: 45_000 + index * 20_000,
}));
longSpec[9] = {
  name: "回归验证",
  alongside: ["phase#10"],
  extraLanes: 3,
  runningForMs: 95_000,
};
longSpec[10] = { name: "性能压测", alongside: ["phase#9"], runningForMs: 40_000 };
// 前 9 站已完成、9/10 并行运行、11 待开始：窗口应保留 8/9/10/11，并把前 8 站折成一行。
const longStatuses = longSpec.map((_, index) =>
  index <= 8 ? "done" : index === 11 ? "pending" : "running",
);
const longGraph = buildGraph(longSpec);
const longRun = buildRun(longSpec, longStatuses, {
  subagentModel: "new-provider/deepseek-v4.1-flash",
});

// 同名演示：阶段名与子代理名逐字相同（实际跑的 test 工作流就是这样），执行者不再复述
// 阶段名——药丸只画 模型 · 耗时，名字留在 tooltip；表头追加本次已花 token。
const sameNameSpec: PhaseSpec[] = [
  {
    name: "步骤一",
    model: "new-provider/deepseek-v4.1-flash$high",
    durationMs: 12_000,
  },
  {
    name: "步骤二",
    task: "说测试，不做任何事情，只回一句收到就好",
    runningForMs: 5_000,
  },
  {
    name: "步骤三",
  },
];
const sameNameGraph = buildGraph(sameNameSpec);
const sameNameRun = buildRun(sameNameSpec, ["done", "running", "pending"], {
  runId: "run#same-name",
  spentTokens: 42118,
});

createRoot(document.getElementById("root")!).render(
  <ZCodeIntlProvider initialLocale={locale}>
    <TooltipProvider>
      <main className="flex min-h-screen flex-col gap-4 bg-background p-4 text-foreground">
        <WorkflowRunDigest
          graph={smallGraph}
          name="Code-Review-Flow"
          runId={smallRun.runId}
          summary={summary(smallRun, "Code-Review-Flow")}
          testIdKey="acceptance-small"
          onOpenPill={() => {
            document.body.dataset.openedPill = "true";
          }}
          onOpenRun={(landing) => {
            document.body.dataset.openedPhase = landing?.phaseId ?? "whole";
          }}
        />
        <WorkflowRunDigest
          graph={longGraph}
          name="release-pipeline"
          runId={longRun.runId}
          summary={summary(longRun, "release-pipeline")}
          testIdKey="acceptance-long"
          onOpenPill={() => {
            document.body.dataset.openedPill = "true";
          }}
          onOpenRun={(landing) => {
            document.body.dataset.openedPhase = landing?.phaseId ?? "whole";
          }}
        />
        <WorkflowRunDigest
          graph={sameNameGraph}
          name="test"
          runId={sameNameRun.runId}
          summary={summary(sameNameRun, "test")}
          testIdKey="acceptance-same-name"
          onOpenPill={() => {
            document.body.dataset.openedPill = "true";
          }}
          onOpenRun={(landing) => {
            document.body.dataset.openedPhase = landing?.phaseId ?? "whole";
          }}
        />
      </main>
    </TooltipProvider>
  </ZCodeIntlProvider>,
);
