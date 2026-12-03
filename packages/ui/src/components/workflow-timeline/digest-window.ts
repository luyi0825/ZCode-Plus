import type { WorkflowTimelineModel } from "./timeline-model.js";

/**
 * 会话内运行卡的纵向阶段窗口（docs/dynamic-workflow/presentation.md「The run card」）。
 *
 * 卡片的角色是“当前发生了什么”的摘要：阶段行上限 8 时全量渲染；更长的流程只保留
 * 当前组 + 前后各一组，其余折成摘要行。所有正在运行、失败与等待补全的组永远可见。
 * 纯函数，不碰 React / DOM——窗口是模型的投影，不是第二份执行事实。
 */
export const DIGEST_FULL_STATIONS = 8;

/** 一个组：单站，或一条并行带（`from..to` 的连续站）。 */
export interface DigestUnit {
  indices: number[];
  parallel: boolean;
}

export interface DigestPhasesEntry {
  kind: "phases";
  unit: DigestUnit;
}

export interface DigestGapEntry {
  kind: "gap";
  placement: "earlier" | "middle" | "later";
  /** 隐藏的站数（不是组数）。 */
  count: number;
  /** 第一枚隐藏站的下标：点摘要行时落到它。 */
  from: number;
}

export type DigestEntry = DigestPhasesEntry | DigestGapEntry;

type DigestModel = Pick<WorkflowTimelineModel, "stations" | "bands">;

/** 并行带折成组；带外每站一组。带的顺序由 `foldPhaseBands` 保证（`from` 升序、不相交）。 */
export function digestUnits(model: DigestModel): DigestUnit[] {
  const units: DigestUnit[] = [];
  let index = 0;
  while (index < model.stations.length) {
    const band = model.bands.find((candidate) => candidate.from === index);
    if (band !== undefined) {
      units.push({
        indices: Array.from({ length: band.to - band.from + 1 }, (_, offset) => band.from + offset),
        parallel: true,
      });
      index = band.to + 1;
    } else {
      units.push({ indices: [index], parallel: false });
      index += 1;
    }
  }
  return units;
}

function unitHas(
  unit: DigestUnit,
  model: DigestModel,
  predicate: (station: DigestModel["stations"][number]) => boolean,
): boolean {
  return unit.indices.some((index) => {
    const station = model.stations[index];
    return station !== undefined && predicate(station);
  });
}

/** 聚焦组：先看正在运行的站，再失败、等待补全，最后退回最后一个到访过的组。 */
function focusUnitIndex(units: readonly DigestUnit[], model: DigestModel): number {
  const findUnit = (predicate: (station: DigestModel["stations"][number]) => boolean): number =>
    units.findIndex((unit) => unitHas(unit, model, predicate));
  const running = findUnit((station) => station.status === "running");
  if (running >= 0) return running;
  const failed = findUnit((station) => station.status === "failed");
  if (failed >= 0) return failed;
  const waiting = findUnit((station) => station.hole?.state === "waiting");
  if (waiting >= 0) return waiting;
  for (let index = units.length - 1; index >= 0; index -= 1) {
    if (unitHas(units[index]!, model, (station) => station.visited)) return index;
  }
  return 0;
}

/**
 * 窗口：≤ 8 站时全量；否则聚焦组 + 前后各一组 + 所有含失败 / 等待补全的组。
 * 返回顺序化的渲染计划：阶段组与摘要行交替，摘要行已按位置（更早 / 中间 / 更晚）归类。
 */
export function digestEntries(model: DigestModel): DigestEntry[] {
  const units = digestUnits(model);
  if (units.length === 0) return [];
  if (model.stations.length <= DIGEST_FULL_STATIONS) {
    return units.map((unit) => ({ kind: "phases", unit }));
  }

  const focus = focusUnitIndex(units, model);
  const visible = new Set<number>([focus, focus - 1, focus + 1]);
  for (const [index, unit] of units.entries()) {
    if (
      unitHas(
        unit,
        model,
        (station) =>
          station.status === "running" ||
          station.status === "failed" ||
          station.hole?.state === "waiting",
      )
    ) {
      visible.add(index);
    }
  }

  const entries: DigestEntry[] = [];
  let gapFrom = -1;
  let gapCount = 0;
  let seenVisible = false;
  for (const [index, unit] of units.entries()) {
    if (visible.has(index)) {
      if (gapCount > 0) {
        entries.push({
          kind: "gap",
          placement: seenVisible ? "middle" : "earlier",
          count: gapCount,
          from: gapFrom,
        });
        gapFrom = -1;
        gapCount = 0;
      }
      entries.push({ kind: "phases", unit });
      seenVisible = true;
    } else {
      if (gapCount === 0) gapFrom = unit.indices[0]!;
      gapCount += unit.indices.length;
    }
  }
  if (gapCount > 0) {
    entries.push({ kind: "gap", placement: "later", count: gapCount, from: gapFrom });
  }
  return entries;
}
