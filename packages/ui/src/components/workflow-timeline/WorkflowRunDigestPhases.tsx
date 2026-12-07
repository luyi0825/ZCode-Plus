import { ChevronRightIcon, PenIcon } from "lucide-react";
import { Fragment, useEffect, useState } from "react";
import type { WorkflowRunState } from "@zcode/shared/zcode-protocol-v4";
import type { StepRunStatus } from "@/components/workflow-graph/types.js";
import { laneDisplayName, type LaneNameFormatter } from "@/components/workflow-graph/lane-name.js";
import { phaseDisplayName } from "@/components/workflow-graph/phase-name.js";
import { cn } from "@/components/lib/utils.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { formatWorkflowDuration } from "@/lib/workflowObservationFormat.js";
import { digestEntries, type DigestGapEntry, type DigestUnit } from "./digest-window.js";
import { StationMeta } from "./WorkflowStationMeta.js";
import { WorkflowAgentPill } from "./WorkflowAgentPill.js";
import { HoleFillMark, HoleWaitingMeta } from "./WorkflowHoleParts.js";
import { stationLampClass } from "./WorkflowTimelineLedge.js";
import type { TimelineFill } from "./timeline-holes.js";
import {
  describeWorkflowSubagentModel,
  workflowSubagentModelTooltip,
  type WorkflowSubagentModelDeps,
} from "./subagent-model-label.js";
import type { TimelinePill, TimelineStation, WorkflowTimelineModel } from "./timeline-model.js";

/**
 * 会话内运行卡的纵向阶段清单（docs/dynamic-workflow/presentation.md「The run card」）。
 *
 * 与确认窗的横向时间线同源（`buildWorkflowTimeline` 的模型）：站从声明序自上而下排，
 * 并行带折成一个虚线框；药丸内联在行尾，最多三枚，余下的是开侧栏的门。长流程只渲染
 * 当前窗口，折叠行本身就是入口——模型仍然只有一份，窗口化只决定“画哪几站”。
 */
const MAX_INLINE_PILLS = 3;

const STATUS_TEXT_CLASS: Record<StepRunStatus, string> = {
  running: "text-warning",
  done: "text-foreground-subtlest",
  failed: "text-destructive",
  pending: "text-foreground-subtlest",
};

/**
 * 运行中的药丸每秒走一格。模型没有时间，时钟只为「耗时还在涨」的那几行存在：全部结算后
 * 定时器就撤掉，静态卡不再每秒重绘。状态初值与 effect 起始各读一次时钟，从 idle 转 running
 * 时不会拿一段旧时间起算。
 */
function useLiveNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

/** 药丸右栏的附属信息：模型名与耗时。缺一段就只画另一段。 */
interface PillMeta {
  modelName?: string;
  /** 执行跨度（毫秒）；运行中的节点按 `now` 算到此刻。 */
  durationMs?: number;
}

/**
 * 一枚药丸的完整读法（docs/dynamic-workflow/presentation.md「The run card」的 executor line）：
 * 谁执行 + 模型 + 耗时。执行者与阶段同名时不再把名字说第二遍（`hideName`）——行首的
 * 阶段名就是「谁」的答案，药丸只补模型与耗时；名字不同的执行者照常带名字。
 */
interface PillPresentation {
  displayName: string;
  /** 执行者名与阶段名相同：不画名字，只画附属信息。 */
  hideName?: true;
  meta?: PillMeta;
  /** 完整名字 / 完整任务头 / 模型规范串，只进 tooltip。 */
  title: string;
}

/** 药丸背后的节点：先按 actor 身份（node 的 siteId 是 ask 站点），再退回该参与者的 step id。 */
function nodesForPill(
  run: WorkflowRunState | undefined,
  pill: TimelinePill,
): WorkflowRunState["nodes"] {
  if (run === undefined) return [];
  const ref = pill.instance ?? pill.slot;
  if (ref !== undefined) {
    const byActor = run.nodes.filter(
      (node) => node.actorSiteId === ref.siteId && node.actorOrdinal === ref.ordinal,
    );
    if (byActor.length > 0) return byActor;
  }
  return run.nodes.filter((node) => pill.stepIds.includes(node.siteId));
}

/**
 * 一枚药丸的执行跨度：最早的起点到最晚的结算；还有节点在跑时算到此刻。
 * 起点缺失（排队中 / 缓存命中 / 旧 journal）就整段缺席——0 不是「很快」，是不知道。
 */
function pillDuration(
  nodes: WorkflowRunState["nodes"],
  now: number,
  live: boolean,
): number | undefined {
  let start: number | undefined;
  let end: number | undefined;
  let running = false;
  for (const node of nodes) {
    if (node.startedAt === undefined) continue;
    start = start === undefined ? node.startedAt : Math.min(start, node.startedAt);
    if (node.phase !== "settled") {
      running = true;
    } else if (node.settledAt !== undefined) {
      end = end === undefined ? node.settledAt : Math.max(end, node.settledAt);
    }
  }
  if (start === undefined) return undefined;
  if (running) return live ? Math.max(0, now - start) : undefined;
  return end === undefined ? undefined : Math.max(0, end - start);
}

/**
 * 药丸右栏的模型词：actor 自己点名的模型 > 本 run 的子代理模型 > 会话模型。
 * 脚本 / 未解析车道不画模型——它们不是 agent；会话模型是「跟随会话」的诚实说法，
 * 不是猜一个模型 id。
 */
function pillModelName(
  pill: TimelinePill,
  actor: WorkflowRunState["actors"][number] | undefined,
  run: WorkflowRunState | undefined,
  deps: WorkflowSubagentModelDeps,
): { name?: string; tooltip?: string } {
  if (pill.laneClass !== "agent") return {};
  const canonical = actor?.model ?? run?.subagentModel;
  if (canonical === undefined) {
    return {
      name: deps.formatMessage({ id: "chat.toolCall.workflow.run.settings.model.session" }),
    };
  }
  const model = describeWorkflowSubagentModel(canonical, deps);
  return {
    name: model.name,
    tooltip: workflowSubagentModelTooltip(deps.formatMessage, model),
  };
}

function pillPresentation(
  pill: TimelinePill,
  stationName: string,
  run: WorkflowRunState | undefined,
  deps: WorkflowSubagentModelDeps,
  now: number,
  live: boolean,
): PillPresentation {
  const displayName = pill.runtimeName ?? laneDisplayName(pill.lane, deps.formatMessage);
  const ref = pill.instance ?? pill.slot;
  const actor =
    ref === undefined
      ? undefined
      : run?.actors.find(
          (candidate) => candidate.siteId === ref.siteId && candidate.ordinal === ref.ordinal,
        );
  const nodes = nodesForPill(run, pill);
  const model = pillModelName(pill, actor, run, deps);
  const durationMs = pillDuration(nodes, now, live);
  const task = nodes.find(
    (node) => node.instructionsHead !== undefined && node.instructionsHead.trim().length > 0,
  )?.instructionsHead;
  const meta: PillMeta | undefined =
    model.name === undefined && durationMs === undefined
      ? undefined
      : {
          ...(model.name === undefined ? {} : { modelName: model.name }),
          ...(durationMs === undefined ? {} : { durationMs }),
        };
  return {
    displayName,
    // 同名的执行者不再复述阶段名；脚本 / 未解析车道不参与（它们的名字回答的是「这里跑的是什么」）。
    ...(pill.laneClass === "agent" && displayName === stationName
      ? { hideName: true as const }
      : {}),
    ...(meta === undefined ? {} : { meta }),
    title: [displayName, task, model.tooltip].filter((part) => part !== undefined).join("\n"),
  };
}

interface PhasesProps {
  model: WorkflowTimelineModel;
  /** 联接的 run：药丸的执行者 / 模型 / 耗时都从它读；缺席时只剩名字。 */
  run?: WorkflowRunState;
  subagentModelProviderName?: (providerId: string) => string | undefined;
  onOpenRun?: (landing?: { phaseId: string }) => void;
  onOpenPill?: (pill: TimelinePill) => void;
  onOpenWorkspace?: (pill: TimelinePill) => void;
}

/** 一段药丸的打开门控：有实例开 agent transcript，有脚本槽位开脚本 transcript。 */
function pillOpen(
  pill: TimelinePill,
  stationName: string,
  onOpenPill: ((pill: TimelinePill) => void) | undefined,
  onOpenWorkspace: ((pill: TimelinePill) => void) | undefined,
  format: LaneNameFormatter,
) {
  const label = pill.runtimeName ?? laneDisplayName(pill.lane, format);
  if (onOpenPill !== undefined && pill.slot !== undefined) {
    return {
      label: format({ id: "chat.toolCall.workflow.timeline.openAgent" }, { name: label }),
      onOpen: () => onOpenPill(pill),
    };
  }
  if (onOpenWorkspace !== undefined && pill.workspace !== undefined) {
    return {
      label: format({ id: "chat.toolCall.workflow.timeline.openScript" }, { phase: stationName }),
      onOpen: () => onOpenWorkspace(pill),
    };
  }
  return undefined;
}

/** 药丸右栏的附属信息：模型名 · 耗时。模型可截断（完整名在 tooltip），耗时永远保留。 */
function PillMetaLine({ meta }: { meta: PillMeta }) {
  return (
    <span
      className="flex min-w-0 items-center gap-1 whitespace-nowrap text-ui-xs text-foreground-subtlest"
      data-pill-duration-ms={
        meta.durationMs === undefined ? undefined : Math.round(meta.durationMs)
      }
      data-pill-model={meta.modelName}
      data-testid="workflow-pill-meta"
    >
      {meta.modelName === undefined ? null : (
        <span className="min-w-0 max-w-[9rem] truncate" title={meta.modelName}>
          {meta.modelName}
        </span>
      )}
      {meta.modelName === undefined || meta.durationMs === undefined ? null : (
        <span aria-hidden className="shrink-0">
          ·
        </span>
      )}
      {meta.durationMs === undefined ? null : (
        <span className="shrink-0 tabular-nums" data-testid="workflow-pill-duration">
          {formatWorkflowDuration(meta.durationMs)}
        </span>
      )}
    </span>
  );
}

function DigestPill({
  pill,
  presentation,
  stationName,
  onOpenPill,
  onOpenWorkspace,
}: {
  pill: TimelinePill;
  presentation: PillPresentation;
  stationName: string;
  onOpenPill?: (pill: TimelinePill) => void;
  onOpenWorkspace?: (pill: TimelinePill) => void;
}) {
  const { intl } = useZCodeIntl();
  const open = pillOpen(
    pill,
    stationName,
    onOpenPill,
    onOpenWorkspace,
    intl.formatMessage.bind(intl),
  );
  return (
    <WorkflowAgentPill
      avatarIndex={pill.avatarIndex}
      className="max-w-full bg-surface"
      label={presentation.hideName === true ? null : undefined}
      laneClass={pill.laneClass}
      name={presentation.displayName}
      size="row"
      status={pill.status}
      title={presentation.title}
      {...(open === undefined ? {} : { open })}
    >
      {presentation.meta === undefined ? null : <PillMetaLine meta={presentation.meta} />}
    </WorkflowAgentPill>
  );
}

/** 行尾药丸：三枚以内全画；超出的是「+n」门，点开运行详情落到这一站。 */
function DigestPills({
  station,
  presentations,
  onOpenPill,
  onOpenRun,
  onOpenWorkspace,
}: {
  station: TimelineStation;
  presentations: ReadonlyMap<string, PillPresentation>;
  onOpenPill?: (pill: TimelinePill) => void;
  onOpenRun?: (landing?: { phaseId: string }) => void;
  onOpenWorkspace?: (pill: TimelinePill) => void;
}) {
  const { intl } = useZCodeIntl();
  const format = intl.formatMessage.bind(intl);
  const stationName = phaseDisplayName(station.naming, format);
  if (station.pills.length === 0) return null;
  const visible = station.pills.slice(0, MAX_INLINE_PILLS);
  const more = station.pills.length - visible.length;
  const moreLabel = format({ id: "chat.toolCall.workflow.timeline.roster.more" }, { count: more });
  return (
    <div className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-1">
      {visible.map((pill) => {
        const presentation = presentations.get(pill.key);
        return presentation === undefined ? null : (
          <DigestPill
            key={pill.key}
            pill={pill}
            presentation={presentation}
            stationName={stationName}
            {...(onOpenPill === undefined ? {} : { onOpenPill })}
            {...(onOpenWorkspace === undefined ? {} : { onOpenWorkspace })}
          />
        );
      })}
      {more <= 0 ? null : onOpenRun === undefined ? (
        <span className="shrink-0 rounded-full bg-surface px-2 py-0.5 text-ui-xs text-foreground-subtlest">
          +{more}
        </span>
      ) : (
        <button
          aria-label={moreLabel}
          className="shrink-0 rounded-full bg-surface px-2 py-0.5 text-ui-xs text-foreground-subtle outline-none transition-colors hover:bg-surface-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
          data-more-count={more}
          data-testid="workflow-digest-pills-more"
          onClick={() => onOpenRun({ phaseId: station.id })}
          title={moreLabel}
          type="button"
        >
          +{more}
        </button>
      )}
    </div>
  );
}

/** 一行阶段：灯 / 名称 / 状态 / 轮次 / 分数在左，药丸在右；名称区可点开侧栏。 */
function DigestPhaseRow({
  station,
  presentations,
  onOpenPill,
  onOpenRun,
  onOpenWorkspace,
}: {
  station: TimelineStation;
  presentations: ReadonlyMap<string, PillPresentation>;
  onOpenPill?: (pill: TimelinePill) => void;
  onOpenRun?: (landing?: { phaseId: string }) => void;
  onOpenWorkspace?: (pill: TimelinePill) => void;
}) {
  const { intl } = useZCodeIntl();
  const format = intl.formatMessage.bind(intl);
  const name = phaseDisplayName(station.naming, format);
  const status = station.status ?? "pending";
  const waiting = station.hole?.state === "waiting";
  const open = station.hole !== undefined && station.hole.state !== "filled";
  const statusWord = waiting
    ? undefined
    : open
      ? null
      : format({ id: `chat.toolCall.workflow.graph.status.${status}` });
  const head = (
    <>
      <span
        aria-hidden
        className={cn(stationLampClass(station.status, station.hole), "mx-0")}
        data-lamp={
          station.hole !== undefined && station.hole.state !== "filled"
            ? `hole-${station.hole.state}`
            : status
        }
      />
      <span
        className={cn(
          "min-w-0 truncate text-ui-base",
          pendingText(status) ? "text-foreground-subtle" : "font-medium text-foreground",
        )}
        data-testid="workflow-timeline-station-head"
        title={name}
      >
        {name}
      </span>
      {station.hole?.state === "filled" ? <HoleFillMark holeId={station.hole.siteId} /> : null}
      {waiting ? <HoleWaitingMeta hole={station.hole} /> : null}
      {statusWord === undefined || statusWord === null ? null : (
        <span className={cn("shrink-0 whitespace-nowrap text-ui-sm", STATUS_TEXT_CLASS[status])}>
          {statusWord}
        </span>
      )}
      <StationMeta station={station} />
    </>
  );
  const rowClass =
    "flex min-w-[10rem] flex-1 items-center gap-2 rounded-md py-0.5 text-left outline-none";
  return (
    <div
      data-fill={station.fill}
      data-station-hole={station.hole?.state}
      data-station-status={status}
      data-station-track={station.track}
      data-testid="workflow-timeline-station"
      className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-md px-1 py-0.5 hover:bg-surface"
    >
      {onOpenRun === undefined ? (
        <div className={rowClass}>{head}</div>
      ) : (
        <button
          aria-label={format({ id: "chat.toolCall.workflow.digest.openPhase" }, { name })}
          className={cn(
            rowClass,
            "cursor-pointer transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40",
          )}
          onClick={() => onOpenRun({ phaseId: station.id })}
          type="button"
        >
          {head}
        </button>
      )}
      <DigestPills
        station={station}
        presentations={presentations}
        {...(onOpenPill === undefined ? {} : { onOpenPill })}
        {...(onOpenRun === undefined ? {} : { onOpenRun })}
        {...(onOpenWorkspace === undefined ? {} : { onOpenWorkspace })}
      />
    </div>
  );
}

function pendingText(status: StepRunStatus): boolean {
  return status === "pending";
}

/** 补全的头：笔 + 留白名，悬在它写下的第一站之前；点它落到那一站。 */
function DigestFillHead({
  fill,
  model,
  onOpenRun,
}: {
  fill: TimelineFill;
  model: WorkflowTimelineModel;
  onOpenRun?: (landing?: { phaseId: string }) => void;
}) {
  const { intl } = useZCodeIntl();
  const first = model.stations[fill.from];
  const face = (
    <>
      <span className="inline-flex size-4 shrink-0 items-center justify-center rounded-sm bg-tag text-foreground-subtle">
        <PenIcon aria-hidden className="size-2.5" />
      </span>
      <span className="min-w-0 truncate text-ui-sm text-foreground-subtle">{fill.name}</span>
    </>
  );
  if (onOpenRun === undefined || first === undefined) {
    return (
      <div
        className="flex items-center gap-1.5 pl-6 text-left"
        data-fill-head={fill.holeId}
        data-testid="workflow-digest-fill-head"
      >
        {face}
      </div>
    );
  }
  return (
    <button
      aria-label={intl.formatMessage(
        { id: "chat.toolCall.workflow.hole.open" },
        { name: fill.name },
      )}
      className="flex cursor-pointer items-center gap-1.5 rounded-md pl-6 text-left outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
      data-fill-head={fill.holeId}
      data-testid="workflow-digest-fill-head"
      onClick={() => onOpenRun({ phaseId: first.id })}
      type="button"
    >
      {face}
    </button>
  );
}

/** 一个组里的阶段行：补全的头按 `fill.from` 插在它写下的第一站前面。 */
function DigestUnitRows({
  unit,
  model,
  fillsByFrom,
  presentations,
  onOpenPill,
  onOpenRun,
  onOpenWorkspace,
}: {
  unit: DigestUnit;
  model: WorkflowTimelineModel;
  fillsByFrom: ReadonlyMap<number, readonly TimelineFill[]>;
  presentations: ReadonlyMap<string, PillPresentation>;
  onOpenPill?: (pill: TimelinePill) => void;
  onOpenRun?: (landing?: { phaseId: string }) => void;
  onOpenWorkspace?: (pill: TimelinePill) => void;
}) {
  return unit.indices.map((index) => {
    const station = model.stations[index];
    if (station === undefined) return null;
    const fills = fillsByFrom.get(index) ?? [];
    return (
      <Fragment key={station.id}>
        {fills.map((fill) => (
          <DigestFillHead
            key={fill.holeId}
            fill={fill}
            model={model}
            {...(onOpenRun === undefined ? {} : { onOpenRun })}
          />
        ))}
        <DigestPhaseRow
          station={station}
          presentations={presentations}
          {...(onOpenPill === undefined ? {} : { onOpenPill })}
          {...(onOpenRun === undefined ? {} : { onOpenRun })}
          {...(onOpenWorkspace === undefined ? {} : { onOpenWorkspace })}
        />
      </Fragment>
    );
  });
}

/** 并行组：虚线框 + 组内上下堆叠；组内是同时关系，组间仍是顺序。 */
function DigestParallelBlock({
  unit,
  model,
  fillsByFrom,
  presentations,
  onOpenPill,
  onOpenRun,
  onOpenWorkspace,
}: {
  unit: DigestUnit;
  model: WorkflowTimelineModel;
  fillsByFrom: ReadonlyMap<number, readonly TimelineFill[]>;
  presentations: ReadonlyMap<string, PillPresentation>;
  onOpenPill?: (pill: TimelinePill) => void;
  onOpenRun?: (landing?: { phaseId: string }) => void;
  onOpenWorkspace?: (pill: TimelinePill) => void;
}) {
  const { intl } = useZCodeIntl();
  return (
    <div
      className="relative rounded-lg border border-dashed border-primary/40 pb-1 pr-2 pt-1"
      data-testid="workflow-digest-parallel"
    >
      <p className="pl-4 text-ui-xs font-medium text-foreground-subtle">
        {intl.formatMessage({ id: "chat.toolCall.workflow.digest.parallel" })}
      </p>
      <div className="flex flex-col">
        <DigestUnitRows
          unit={unit}
          model={model}
          fillsByFrom={fillsByFrom}
          presentations={presentations}
          {...(onOpenPill === undefined ? {} : { onOpenPill })}
          {...(onOpenRun === undefined ? {} : { onOpenRun })}
          {...(onOpenWorkspace === undefined ? {} : { onOpenWorkspace })}
        />
      </div>
    </div>
  );
}

/** 折叠行：本身就是一个入口，落到缺口的第一站。 */
function DigestGapRow({
  gap,
  model,
  onOpenRun,
}: {
  gap: DigestGapEntry;
  model: WorkflowTimelineModel;
  onOpenRun?: (landing?: { phaseId: string }) => void;
}) {
  const { intl } = useZCodeIntl();
  const format = intl.formatMessage.bind(intl);
  const label = format(
    { id: `chat.toolCall.workflow.digest.gap.${gap.placement}` },
    { count: gap.count },
  );
  const first = model.stations[gap.from];
  const face = (
    <>
      <span aria-hidden className="mx-0 size-2.5 shrink-0 rounded-full border border-border" />
      <span className="min-w-0 flex-1 truncate text-ui-sm text-foreground-subtlest">{label}</span>
      <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-foreground-subtlest" />
    </>
  );
  if (onOpenRun === undefined || first === undefined) {
    return (
      <div
        className="flex items-center gap-2 rounded-md px-1 py-1"
        data-gap-count={gap.count}
        data-gap-placement={gap.placement}
        data-testid="workflow-digest-gap"
      >
        {face}
      </div>
    );
  }
  return (
    <button
      aria-label={format({ id: "chat.toolCall.workflow.digest.gapOpen" }, { count: gap.count })}
      className="flex cursor-pointer items-center gap-2 rounded-md px-1 py-1 text-left outline-none transition-colors hover:bg-surface focus-visible:ring-2 focus-visible:ring-ring/40"
      data-gap-count={gap.count}
      data-gap-placement={gap.placement}
      data-testid="workflow-digest-gap"
      onClick={() => onOpenRun({ phaseId: first.id })}
      type="button"
    >
      {face}
    </button>
  );
}

/** 运行卡的阶段清单本体；`entries` 由纯窗口函数给出。 */
export function WorkflowRunDigestPhases({
  model,
  run,
  subagentModelProviderName,
  onOpenPill,
  onOpenRun,
  onOpenWorkspace,
}: PhasesProps) {
  const { intl } = useZCodeIntl();
  const format = intl.formatMessage.bind(intl);
  // 还在跑、且有节点已派出（才有 startedAt 可算）：只有这种情况下才需要每秒走表。
  const live = run?.status === "running" || run?.status === "pending";
  const ticking =
    live &&
    (run?.nodes.some((node) => node.phase !== "settled" && node.startedAt !== undefined) ?? false);
  const now = useLiveNow(ticking);
  const fillsByFrom = new Map<number, TimelineFill[]>();
  for (const fill of model.fills ?? []) {
    const list = fillsByFrom.get(fill.from) ?? [];
    list.push(fill);
    fillsByFrom.set(fill.from, list);
  }
  if (model.stations.length === 0) return null;
  const entries = digestEntries(model);
  // 只为窗口内的药丸算右栏：长流程（可能上千站）不在这里做全量投影。
  const presentations = new Map<string, PillPresentation>();
  const deps: WorkflowSubagentModelDeps = {
    formatMessage: format,
    ...(subagentModelProviderName === undefined ? {} : { providerName: subagentModelProviderName }),
  };
  for (const entry of entries) {
    if (entry.kind !== "phases") continue;
    for (const index of entry.unit.indices) {
      const station = model.stations[index];
      if (station === undefined) continue;
      const stationName = phaseDisplayName(station.naming, format);
      for (const pill of station.pills) {
        presentations.set(pill.key, pillPresentation(pill, stationName, run, deps, now, live));
      }
    }
  }
  return (
    <div
      className="relative flex flex-col gap-0.5 pb-0.5 pt-1"
      data-testid="workflow-digest-phases"
    >
      {/* 一根连续的竖轨：灯心落在轨道上；折叠行用一枚空心点占位。 */}
      <span
        aria-hidden
        className="absolute bottom-2 left-[9px] top-2 w-px bg-border"
        data-testid="workflow-digest-rail"
      />
      {entries.map((entry, index) =>
        entry.kind === "phases" ? (
          entry.unit.parallel ? (
            <DigestParallelBlock
              key={`phases-${entry.unit.indices[0]}`}
              unit={entry.unit}
              model={model}
              fillsByFrom={fillsByFrom}
              presentations={presentations}
              {...(onOpenPill === undefined ? {} : { onOpenPill })}
              {...(onOpenRun === undefined ? {} : { onOpenRun })}
              {...(onOpenWorkspace === undefined ? {} : { onOpenWorkspace })}
            />
          ) : (
            <DigestUnitRows
              key={`phase-${entry.unit.indices[0]}`}
              unit={entry.unit}
              model={model}
              fillsByFrom={fillsByFrom}
              presentations={presentations}
              {...(onOpenPill === undefined ? {} : { onOpenPill })}
              {...(onOpenRun === undefined ? {} : { onOpenRun })}
              {...(onOpenWorkspace === undefined ? {} : { onOpenWorkspace })}
            />
          )
        ) : (
          <DigestGapRow
            key={`gap-${index}-${entry.placement}`}
            gap={entry}
            model={model}
            {...(onOpenRun === undefined ? {} : { onOpenRun })}
          />
        ),
      )}
    </div>
  );
}
