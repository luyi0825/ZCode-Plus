import { assignArcLanes } from "./timeline-bands.js";
import type { TimelineArc, TimelineBand } from "./timeline-model.js";

/**
 * 横向时间线的几何常量。与设计画布逐字相同：
 * 站宽 168、站距 24，灯落在站左缘 + 17（药丸头像列）。单独成文件是因为边檐的
 * 纯几何要读它们，而它不该反过来依赖渲染组件。
 *
 * 带（docs/dynamic-workflow/presentation.md「Bands on the card」）渲染成**一列**：
 * 成员站上下堆叠，占一个站位槽；`SPINE_X` 是脊柱线相对站左缘的偏移，正落在灯心左侧。
 * 旧的站台行（PLATFORM_ROW / CAPTION_X）与分叉/汇合点（FORK_BACK / MERGE_BACK）随
 * 2026-12-02 的列式布局退役。
 */
export const STATION_WIDTH = 168;
export const STATION_GAP = 24;
export const STATION_PITCH = STATION_WIDTH + STATION_GAP;
/** 灯心距站左缘的距离：外边距 12 + 半径 5。 */
export const MARK_X = 17;

/** 轨道行高。 */
export const RAIL_ROW = 24;
/** 相邻两条弧道的高差。 */
export const ARC_LANE = 14;
/**
 * 最低的弧道离轨道中线的高度。它必须装得下：圆角 8 + 落地的竖段（箭头 5.25 长，再留几像素的直线，
 * 箭头才像从上面落下来的）。之前是 16：圆角占掉 8 之后竖段只剩 −1px——最后一段反而向上走了一像素，
 * `marker-end` 跟着朝上，箭头就「不见了」。
 */
export const ARC_BASE = 26;
/** 同一枚灯上相邻两个弧端（起飞或落地）的间距。 */
export const TERMINAL_PITCH = 10;
export const PILL_HEIGHT = 32;
export const PILL_GAP = 6;

/** 列脊柱线的 x：站左缘往左 12，与灯心（左缘 + 17）之间留出短横的余地。 */
export const SPINE_X = 12;
/** 成员灯接到脊柱的短横长度。 */
export const SPINE_STUB = 8;
/** 带内相邻两个成员块之间的空隙。 */
export const MEMBER_GAP = 8;
/** 汇出括号从末成员灯行回升到主线行的圆角半径。 */
export const BRACKET_RISE = 8;
/** 没有前驱时那截尾巴的长度，与没有汇合站时那截残段的长度。 */
export const TAIL = 4;
export const STUB = 6;

/**
 * 补全的头那一行（docs/dynamic-workflow/presentation.md「Holes on the timeline」）：只在有补全的时间线上
 * 存在，24px，压在弧道之上——笔 12px 对准第一枚新灯的 x，名字与 `· T` 跟在后面，没有底也没有线。
 */
export const HEAD_ROW = 24;
/** 尾巴留白在末站之后多占的宽度：开着时是淡出的虚线残段，补全后是头落下的余地。 */
export const TAIL_STUB = 40;

/**
 * 每站的列号：带（区间互不重叠、按 from 升序）的全体成员共享一列，带外各站独占一列。
 * 列沿声明序自左向右推进。
 */
export function columnAssignments(
  bands: readonly TimelineBand[],
  stationCount: number,
): number[] {
  const columns: number[] = [];
  let col = 0;
  let bandAt: TimelineBand | undefined;
  let bandColumn = -1;
  for (let i = 0; i < stationCount; i += 1) {
    const covering = bands.find((band) => band.from <= i && i <= band.to);
    if (covering !== undefined) {
      if (covering !== bandAt) {
        bandAt = covering;
        bandColumn = col;
        col += 1;
      }
      columns.push(bandColumn);
    } else {
      bandAt = undefined;
      columns.push(col);
      col += 1;
    }
  }
  return columns;
}

export function timelineWidth(columnCount: number, inset = 0, tail = false): number {
  return columnCount === 0
    ? 0
    : (columnCount - 1) * STATION_PITCH + STATION_WIDTH + inset + (tail ? TAIL_STUB : 0);
}

/** 第 c 列的左缘。 */
export function columnX(column: number, inset = 0): number {
  return column * STATION_PITCH + inset;
}

/** 一列的灯心 x。 */
export function lampX(column: number, inset = 0): number {
  return columnX(column, inset) + MARK_X;
}

/** 第 i 站所在的带；带外 undefined（`timeline-bands.ts` 的同名函数只认下标带，这里认模型的带）。 */
export function bandAt(bands: readonly TimelineBand[], index: number): TimelineBand | undefined {
  return bands.find((band) => band.from <= index && index <= band.to);
}

/**
 * 卡片把所有弧放进主线上方的**同一层空气**（spec「Bands on the card」）：模型按轨道分的
 * air 在这里合并，整组重分道——按跨度从短到长贪心着色，载荷序破平。返回与 `arcs` 一一
 * 对应的车道号与车道数。
 */
export function cardArcLanes(arcs: readonly TimelineArc[]): {
  lanes: number[];
  count: number;
} {
  const order = arcs
    .map((arc, at) => ({ arc, at }))
    .sort(
      (left, right) =>
        Math.abs(left.arc.from - left.arc.to) - Math.abs(right.arc.from - right.arc.to) ||
        left.at - right.at,
    );
  const placed = assignArcLanes(order.map(({ arc }) => ({ from: arc.from, to: arc.to })));
  const lanes = order.map(({ at }) => 0);
  order.forEach(({ at }, k) => {
    lanes[at] = placed[k]!.lane;
  });
  return { count: lanes.reduce((max, lane) => Math.max(max, lane + 1), 0), lanes };
}

/**
 * 一条弧的两端挂在哪。同带内源的弧两端都是灯；其余的弧把带当一个节点：源在带里就从带的
 * 汇出括号起飞（`fromBand`），目标在带里就落在带的入口上（`toBand`）。
 */
export interface ArcEnds {
  inBand: boolean;
  fromBand: boolean;
  toBand: boolean;
}

export function arcEnds(
  arc: Pick<TimelineArc, "from" | "to">,
  bands: readonly TimelineBand[],
): ArcEnds {
  const source = bandAt(bands, arc.from);
  const target = bandAt(bands, arc.to);
  const inBand = source !== undefined && source === target;
  return {
    fromBand: !inBand && source !== undefined,
    inBand,
    toBand: !inBand && target !== undefined,
  };
}

/**
 * 弧端的槽位：弧在灯上的两端——源站的**起飞**、目标站的**落地**——
 * 都是这一站的弧端。一站的弧端各占一个槽，槽距 `TERMINAL_PITCH`，以灯心为中；只有一个弧端的站仍用
 * 灯心，于是没有冲突的时间线逐像素不动。
 *
 * 槽的次序，自左向右：先是远端在这一站**左边**的弧端，再是远端在**右边**的；每一侧里**车道最低的在
 * 最外面**。带的入口与汇出括号不占槽：落在入口上的只有落地、从括号上起飞的只有起飞，同一个点上的
 * 竖段像 strand 一样共用一条线，下面永远不会压着箭头。
 *
 * 返回与 `arcs` 一一对应的两列偏移（相对灯心，px）；端点不是灯的那一侧恒为 0。
 */
export function arcTerminalOffsets(
  arcs: readonly Pick<TimelineArc, "from" | "to">[],
  bands: readonly TimelineBand[],
  /** 卡片重分道后的车道号，与 `arcs` 一一对应。 */
  lanes: readonly number[],
): { takeoff: number[]; landing: number[] } {
  const takeoff = arcs.map(() => 0);
  const landing = arcs.map(() => 0);
  interface Terminal {
    arc: number;
    end: "takeoff" | "landing";
    /** 远端在左 −1、在右 1。 */
    side: -1 | 1;
    lane: number;
  }
  const byStation = new Map<number, Terminal[]>();
  const add = (station: number, terminal: Terminal): void => {
    const list = byStation.get(station) ?? [];
    list.push(terminal);
    byStation.set(station, list);
  };
  arcs.forEach((arc, j) => {
    const ends = arcEnds(arc, bands);
    // 带级弧（端点在带里，含同带自环）画在进/出括号上，不占任何灯的槽。
    if (!ends.fromBand && !ends.inBand) {
      add(arc.from, { arc: j, end: "takeoff", lane: lanes[j] ?? 0, side: arc.to > arc.from ? 1 : -1 });
    }
    if (!ends.toBand && !ends.inBand) {
      add(arc.to, { arc: j, end: "landing", lane: lanes[j] ?? 0, side: arc.from > arc.to ? 1 : -1 });
    }
  });
  for (const list of byStation.values()) {
    // 同一站、同一层空里的弧两两相交（闭区间），车道必不相同；稳定排序让弧序兜底。
    list.sort(
      (left, right) =>
        left.side - right.side || (left.side < 0 ? left.lane - right.lane : right.lane - left.lane),
    );
    list.forEach((terminal, k) => {
      const offset = (k - (list.length - 1) / 2) * TERMINAL_PITCH;
      if (terminal.end === "takeoff") takeoff[terminal.arc] = offset;
      else landing[terminal.arc] = offset;
    });
  }
  return { landing, takeoff };
}

/**
 * 时间线的布局：主线一行、上方一层弧道空气，带列向下悬挂。
 * 每站的列号、左缘、站头行中线与药丸列顶都在这里算好，渲染层不再自行推 x/y。
 */
export interface TimelineLayout {
  /** 每站的列号（带成员共享一列）。 */
  columns: number[];
  /** 每站左缘 x。 */
  x: number[];
  /** 每站灯心 x。 */
  lamps: number[];
  /** 主线（轨道行）中线 y。 */
  railY: number;
  /** 每站站头行中线 y：带外站与带的首成员在主线上，其余成员向下堆叠。 */
  headY: number[];
  /** 每站药丸列顶 y。 */
  pillsTop: number[];
  /** 卡片重分道后的弧车道数。 */
  arcLanes: number;
  /** 内容总高（不含底部 8px 滚动条）。 */
  contentHeight: number;
  /** 列数。 */
  columnCount: number;
  /** 整根轨道右移的量：有带从站 0 起时 12（脊柱要有落脚的地方），否则 0。 */
  inset: number;
  /** 画面上有带。 */
  banded: boolean;
}

/**
 * 布局的排布：自上而下先留弧道空气（卡片把全部弧放进同一层），再一行 24px 的主线；
 * 带列向下悬挂——首成员的站头在主线上，后续成员按「站头行 + 药丸列 + 成员间距」向下堆叠。
 * 没有弧时空气留 6px 呼吸。没有带时整站一列、全体站头在主线上，逐像素回到旧的非带布局。
 */
export function timelineLayout(
  arcs: readonly TimelineArc[],
  bands: readonly TimelineBand[],
  stationCount: number,
  /** 每站药丸列的高（`stationHeight`，纯函数可离渲染算出）；缺的站按 0 计。 */
  heights: readonly number[],
  /** 有补全的时间线：最上面先留出头那一行（`HEAD_ROW`），其余整套式子原样下移。 */
  heads = false,
): TimelineLayout {
  const columns = columnAssignments(bands, stationCount);
  const banded = bands.length > 0;
  const inset = banded && bands.some((band) => band.from === 0) ? SPINE_X : 0;
  const x = columns.map((column) => columnX(column, inset));
  const lamps = x.map((left) => left + MARK_X);

  const { count: arcLanes } = cardArcLanes(arcs);
  let y = heads ? HEAD_ROW : 0;
  const air =
    arcLanes === 0 ? 6 : 8 + ARC_BASE - RAIL_ROW / 2 + ARC_LANE * (arcLanes - 1);
  y += air;
  const railY = y + RAIL_ROW / 2;
  y += RAIL_ROW;

  const headY: number[] = [];
  const pillsTop: number[] = [];
  for (let i = 0; i < stationCount; i += 1) {
    const band = banded ? bands.find((b) => b.from <= i && i <= b.to) : undefined;
    const first =
      band === undefined
        ? true
        : i === band.from || i === 0;
    if (first || i === 0) {
      headY.push(railY);
      pillsTop.push(railY + RAIL_ROW / 2 + 8);
    } else {
      const prevTop = pillsTop[i - 1] ?? y + 8;
      const prevHeight = heights[i - 1] ?? 0;
      headY.push(prevTop + prevHeight + MEMBER_GAP + RAIL_ROW / 2);
      pillsTop.push(headY[i]! + RAIL_ROW / 2 + 8);
    }
    y = Math.max(y, pillsTop[i]! + (heights[i] ?? 0));
  }

  const columnCount = columns.length === 0 ? 0 : columns[columns.length - 1]! + 1;
  return {
    arcLanes,
    banded,
    columnCount,
    columns,
    contentHeight: y,
    headY,
    inset,
    lamps,
    pillsTop,
    railY,
    x,
  };
}
