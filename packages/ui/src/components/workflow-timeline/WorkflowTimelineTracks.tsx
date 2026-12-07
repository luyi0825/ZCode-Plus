import { useId } from "react";
import type {
  TimelineBand,
  TimelineInk,
  WorkflowTimelineModel,
} from "./timeline-model.js";
import {
  BRACKET_RISE,
  SPINE_STUB,
  SPINE_X,
  STATION_WIDTH,
  STUB,
  TAIL,
  type TimelineLayout,
} from "./timeline-geometry.js";
import { MarchLight } from "./WorkflowMarchLight.js";

/**
 * 带的脊柱层（docs/dynamic-workflow/presentation.md「Bands on the card」），画在弧那一层
 * SVG 里。列式布局下带只剩三样结构：
 *
 * - **脊柱**：一条竖线串起带内全体成员的灯行，说「这些并行」——它从不 march；
 * - **成员短横**：主线下方的成员由一根 8px 短横接到脊柱（首成员不需要，进站的轨道段从左边来）；
 * - **汇出括号**：从末成员的灯右行、8px 圆角升回主线，再横到目标——带作为整体在这里回到主线，
 *   这是旧分叉/汇合曲线的替身，行进的光照旧叠在它上面。
 *
 * 主线上的直线段（含流轨）是 DOM border，画在 `WorkflowStationColumns` 里；双线段与带内
 * 其余的边不画——脊柱已经把并行说清楚了。
 */
const INK_STROKE: Record<TimelineInk, string> = {
  faint: "var(--color-workflow-trace)",
  march: "var(--color-workflow-trace-strong)",
  strong: "var(--color-workflow-trace-strong)",
};

/** 画面上的一段结构：一条路径、一种墨，外加首尾两点（行进光的渐变端点）。 */
export interface BandPiece {
  key: string;
  d: string;
  start: { x: number; y: number };
  end: { x: number; y: number };
  ink: TimelineInk;
  kind: "spine" | "stub" | "bracket" | "tail";
  dashed?: true;
  /** 行进的段：叠光的路径比 `d` 短 6px，停在目标端。 */
  litD?: string;
}

/** 脊柱与括号（纯函数）：带模型 + 布局 → SVG 段。 */
export function bandPieces(
  model: Pick<WorkflowTimelineModel, "bands" | "rails" | "stations">,
  layout: TimelineLayout,
): BandPiece[] {
  const { bands, rails, stations } = model;
  const { headY, lamps, railY, x } = layout;
  const pieces: BandPiece[] = [];
  for (const band of bands) {
    const members: number[] = [];
    for (let i = band.from; i <= band.to; i += 1) members.push(i);
    const spineXv = x[band.from]! - SPINE_X;
    const anyVisited = members.some((i) => stations[i]?.visited === true);
    const ink: TimelineInk = anyVisited ? "strong" : "faint";
    const dashed = members.some((i) => stations[i]?.hole?.state === "waiting") || undefined;
    const lastY = headY[band.to] ?? railY;
    pieces.push({
      d: `M${spineXv},${railY} V${lastY}`,
      end: { x: spineXv, y: lastY },
      ink,
      key: `spine:${band.from}`,
      kind: "spine",
      dashed,
      start: { x: spineXv, y: railY },
    });
    for (const i of members) {
      if (i === band.from) continue;
      pieces.push({
        d: `M${spineXv},${headY[i]!} H${lamps[i]! - SPINE_STUB}`,
        end: { x: lamps[i]! - SPINE_STUB, y: headY[i]! },
        ink,
        key: `stub:${i}`,
        kind: "stub",
        dashed,
        start: { x: spineXv, y: headY[i]! },
      });
    }
    if (band.pred === undefined) {
      // 没有前驱：主线自己长出一截尾巴 TAIL，接进首成员的灯。
      pieces.push({
        d: `M${spineXv - TAIL},${railY} H${lamps[band.from]! - 8}`,
        end: { x: lamps[band.from]! - 8, y: railY },
        ink: band.tracks[0]!.entry,
        key: `tail:${band.from}`,
        kind: "tail",
        start: { x: spineXv - TAIL, y: railY },
      });
    }
  }
  // 汇出括号：模型里「末成员 → 汇合站 / 相邻带 / 残段」的 plain rail，起点行不在主线上。
  for (const rail of rails) {
    if (rail.kind === "twin" || rail.kind === "stream" || rail.kind === "fork" || rail.kind === "merge") {
      continue;
    }
    const fromY = headY[rail.from];
    if (fromY === undefined || fromY === railY) continue;
    const band = bands.find((b) => b.to === rail.from);
    if (band === undefined) continue;
    const riseX = x[band.to]! + STATION_WIDTH + 4;
    const startX = lamps[band.to]! + 8;
    const startY = headY[band.to]!;
    const d = `M${startX},${startY} H${riseX - BRACKET_RISE} Q${riseX},${startY} ${riseX},${startY - BRACKET_RISE} V${railY + BRACKET_RISE} Q${riseX},${railY} ${riseX + BRACKET_RISE},${railY}`;
    const litD = `${d} V${railY - 6}`;
    if (band.join === undefined) {
      // 没有汇合站：升回主线后再跑一小截残段。
      pieces.push({
        d: `${d} H${riseX + BRACKET_RISE + STUB}`,
        end: { x: riseX + BRACKET_RISE + STUB, y: railY },
        ink: rail.ink,
        key: `bracket:${rail.from}>${rail.to}`,
        kind: "bracket",
        litD: `${litD} H${riseX + BRACKET_RISE + STUB - 6}`,
        start: { x: startX, y: startY },
      });
    } else {
      const targetX = lamps[rail.to] ?? riseX + BRACKET_RISE + STUB;
      pieces.push({
        d: `${d} H${targetX - 8}`,
        end: { x: targetX - 8, y: railY },
        ink: rail.ink,
        key: `bracket:${rail.from}>${rail.to}`,
        kind: "bracket",
        litD: `${litD} H${Math.max(riseX + BRACKET_RISE, targetX - 14)}`,
        start: { x: startX, y: startY },
      });
    }
  }
  return pieces;
}

/**
 * 脊柱层挂在弧那一层 SVG 里；渐变 id 要在整张 SVG 里唯一：实例前缀 + 段的 key。
 */
export function WorkflowBandSpines({
  layout,
  model,
}: {
  model: Pick<WorkflowTimelineModel, "bands" | "rails" | "stations">;
  layout: TimelineLayout;
}) {
  const { headY, x } = layout;
  const pieces = bandPieces(model, layout);
  const gradientBase = useId();
  return (
    <g>
      {pieces.map((piece) => (
        <g
          data-band-ink={piece.ink}
          data-band-kind={piece.kind}
          data-testid="workflow-timeline-band-piece"
          key={piece.key}
        >
          <path
            className="wf-ink"
            d={piece.d}
            fill="none"
            stroke={INK_STROKE[piece.ink]}
            strokeDasharray={piece.dashed ? "1 2" : undefined}
            strokeLinecap="round"
            strokeWidth={1}
          />
          {piece.ink === "march" && piece.litD !== undefined ? (
            <MarchLight
              d={piece.litD}
              from={piece.start}
              id={`${gradientBase}lit-${piece.key.replace(/[^\w-]/g, "-")}`}
              to={piece.end}
            />
          ) : null}
        </g>
      ))}
    </g>
  );
}
