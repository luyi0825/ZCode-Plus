import type { ReactNode } from "react";
import type { TimelineArc, TimelineBand, TimelineInk } from "./timeline-model.js";
import {
  ARC_BASE,
  ARC_LANE,
  arcEnds,
  arcTerminalOffsets,
  bandAt,
  cardArcLanes,
  STATION_WIDTH,
  type TimelineLayout,
} from "./timeline-geometry.js";
import { MarchLight } from "./WorkflowMarchLight.js";
import { STREAM_GAP, StreamChevrons } from "./WorkflowStreamChevrons.js";

/**
 * 弧层：时间线唯一的一层 SVG，只画
 * 非相邻的边。从源站的灯升到自己的弧道、横到目标站、落回目标的灯上，箭头朝下。一站的弧端——
 * 落地与起飞一视同仁——各占一个槽、槽距 10px（`arcTerminalOffsets`：远端在左的在左、在右的在右，
 * 每一侧车道最低的在最外面），于是出去的竖段不会穿过进来的箭头。首次出现时从源画到目标
 * （`pathLength=1` 让 dashoffset 与几何无关）；之后只换墨色；正在走的边叠一层不动的光
 * （`MarchLight`：朝着灯那一头渐亮），动作留给灯自己。
 *
 * 列式布局（docs/dynamic-workflow/presentation.md「Bands on the card」）：全部弧住主线上方的
 * **同一层空气**，车道由 `cardArcLanes` 在卡片上重分（按跨度贪心，跨带的旧 air 分组取消）。
 * 带是**一个节点**：端点在带里的弧（含同带自环）一律画在带的进/出括号上——起飞在汇出括号顶
 * （主线上方 3px），落地在入口（首成员的灯，主线上方 4px），都不占灯的槽。
 */
const INK_STROKE: Record<TimelineInk, string> = {
  faint: "var(--color-workflow-trace)",
  march: "var(--color-workflow-trace-strong)",
  strong: "var(--color-workflow-trace-strong)",
};

export function WorkflowTimelineArcs({
  arcs,
  bands,
  children,
  height,
  layout,
  markerId,
  width,
}: {
  arcs: readonly TimelineArc[];
  bands: readonly TimelineBand[];
  layout: TimelineLayout;
  width: number;
  height: number;
  markerId: string;
  children?: ReactNode;
}) {
  const { lanes } = cardArcLanes(arcs);
  const terminals = arcTerminalOffsets(arcs, bands, lanes);
  const { railY } = layout;
  // 整层是装饰，不接指针。修复原因（2026-09-29 实测）：这层 SVG 铺满整张时间线、又画在补全的头之后，
  // 头那一行的悬停与点击全被它吞掉——框点不亮，点头也开不了侧板。站与药丸画在它之上，所以此前没人发现。
  return (
    <svg
      aria-hidden
      className="pointer-events-none absolute left-0 top-0 overflow-visible"
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      width={width}
    >
      <defs>
        {(["faint", "strong"] as const).map((ink) => (
          <marker
            id={`${markerId}-${ink}`}
            key={ink}
            markerHeight="6"
            markerWidth="6"
            orient="auto-start-reverse"
            refX="7"
            refY="4"
            viewBox="0 0 8 8"
          >
            <path d="M0,0.5 L7,4 L0,7.5 Z" fill={INK_STROKE[ink]} />
          </marker>
        ))}
      </defs>
      {children}
      {arcs.map((arc, j) => {
        // 带是一个节点：端点在带里的弧（含同带自环）画在进/出括号上；其余弧两端都是灯。
        const { fromBand, inBand, toBand } = arcEnds(arc, bands);
        const sourceBand = fromBand || inBand ? bandAt(bands, arc.from) : undefined;
        const targetBand = toBand || inBand ? bandAt(bands, arc.to) : undefined;
        const ly = railY - ARC_BASE - ARC_LANE * (lanes[j] ?? 0);
        const xa =
          sourceBand !== undefined
            ? (layout.x[sourceBand.to] ?? 0) + STATION_WIDTH + 4
            : (layout.lamps[arc.from] ?? 0) + terminals.takeoff[j]!;
        const xb =
          targetBand !== undefined
            ? (layout.lamps[targetBand.from] ?? 0)
            : (layout.lamps[arc.to] ?? 0) + terminals.landing[j]!;
        const sign = xb < xa ? -1 : 1;
        // 起飞与落地都贴着**端点自己的行**：带端画在进出括号上（主线上方 3 / 4px），站是它的灯那一行。
        const ya = sourceBand !== undefined ? railY - 3 : (layout.headY[arc.from] ?? railY) - 7;
        const yb = targetBand !== undefined ? railY - 4 : (layout.headY[arc.to] ?? railY) - 9;
        const tail = `V${yb}`;
        // 流弧（presentation.md「Stream rails」）：横段在正中断开，让出朝弧的方向的一组 chevron。
        const mid = (xa + xb) / 2;
        const across = arc.stream
          ? `H${mid - (STREAM_GAP / 2) * sign} M${mid + (STREAM_GAP / 2) * sign},${ly} H${xb - 8 * sign}`
          : `H${xb - 8 * sign}`;
        const path = `M${xa},${ya} V${ly + 8} Q${xa},${ly} ${xa + 8 * sign},${ly} ${across} Q${xb},${ly} ${xb},${ly + 8} ${tail}`;
        const ink = arc.ink === "march" ? "strong" : arc.ink;
        return (
          <g
            data-arc-from={arc.from}
            data-arc-ink={arc.ink}
            data-arc-stream={arc.stream ? "true" : undefined}
            data-arc-to={arc.to}
            data-testid="workflow-timeline-arc"
            key={`${arc.from}-${arc.to}-${arc.air}`}
          >
            <path
              className="wf-ink wf-draw"
              d={path}
              fill="none"
              markerEnd={`url(#${markerId}-${ink})`}
              pathLength={1}
              stroke={INK_STROKE[ink]}
              strokeWidth={1}
            />
            {arc.stream ? (
              <StreamChevrons
                direction={sign < 0 ? "left" : "right"}
                ink={arc.ink}
                x={mid}
                y={ly}
              />
            ) : null}
            {arc.ink === "march" && !arc.stream ? (
              // 行进边的光短 6px 收住，停在箭头根部。
              <MarchLight
                d={`${path.slice(0, -tail.length)}V${yb - 6}`}
                from={{ x: xa, y: ya }}
                id={`${markerId}-lit-${j}`}
                to={{ x: xb, y: yb - 6 }}
              />
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}
