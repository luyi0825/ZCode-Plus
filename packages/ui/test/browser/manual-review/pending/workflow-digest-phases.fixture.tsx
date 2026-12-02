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
 * 两张卡：5 阶段（全部可见，前三步并行）与 12 阶段（窗口化：8 个更早阶段折叠成一行，
 * 当前并行组 + 前后各一组可见；第 9 阶段 4 个子代理走 +n 门）。不依赖宿主、store 或服务。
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
      lanes.push({ id: lane, name: laneIndex === 0 ? `代理 ${index + 1}` : `代理 ${index + 1}-${laneIndex}` });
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
): WorkflowRunState {
  const actors: WorkflowRunState["actors"] = [];
  const nodes: NonNullable<WorkflowRunState["nodes"]> = [];
  spec.forEach((phase, index) => {
    const count = 1 + (phase.extraLanes ?? 0);
    for (let laneIndex = 0; laneIndex < count; laneIndex += 1) {
      const lane = `actor#${index}-${laneIndex}`;
      const step = `ask#${index}-${laneIndex}`;
      const status = statuses[index]!;
      actors.push({
        siteId: lane,
        ordinal: 1,
        name: laneIndex === 0 ? `代理 ${index + 1}` : `代理 ${index + 1}-${laneIndex}`,
        sessionId: `session#${index}-${laneIndex}`,
        status: status === "done" ? "completed" : status === "running" ? "running" : "waiting",
      });
      if (status !== "pending") {
        nodes.push({
          siteId: step,
          ordinal: 1,
          kind: "ask",
          phase: status === "done" ? "settled" : "executing",
          ...(status === "done" ? { outcome: "ok" as const } : {}),
          actorSiteId: lane,
          actorOrdinal: 1,
        });
      }
    }
  });
  return {
    runId: "run#acceptance",
    toolCallId: "tool#acceptance",
    status: "running",
    usage: { spentTokens: 0, nodesUsed: nodes.length },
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

const smallSpec: PhaseSpec[] = [
  { name: "通过orc进行CR", alongside: ["phase#1", "phase#2"] },
  { name: "调用链路CR", alongside: ["phase#2"] },
  { name: "代码规范CR" },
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

const longSpec: PhaseSpec[] = Array.from({ length: 12 }, (_, index) => ({
  name: `阶段 ${index + 1}`,
})) as PhaseSpec[];
longSpec[9] = {
  name: "集成测试 A",
  alongside: ["phase#10"],
  extraLanes: 3,
};
longSpec[10] = { name: "集成测试 B", alongside: ["phase#9"] };
longSpec[9]!.alongside = ["phase#10"];
longSpec[0]!.alongside = undefined;
// 前 9 站已完成、9/10 并行运行、11 待开始：窗口应保留 8/9/10/11，并把前 8 站折成一行。
const longStatuses = longSpec.map((_, index) =>
  index <= 8 ? "done" : index === 11 ? "pending" : "running",
);
const longGraph = buildGraph(longSpec);
const longRun = buildRun(longSpec, longStatuses);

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
      </main>
    </TooltipProvider>
  </ZCodeIntlProvider>,
);
