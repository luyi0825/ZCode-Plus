import { releaseControlledReplay } from "#e2e/helpers/controlled-replay";
import { clearAppData, pinE2ELocale } from "#e2e/helpers/desktop-app";
import {
  approveV4Permission,
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4AssistantMessageContaining,
  waitForV4PermissionDialog,
} from "#e2e/helpers/v4-conversation";
import { getLatestUpstreamToolResultByToolCallId } from "#e2e/helpers/conversation-session-network";

// 会话内运行卡的纵向阶段模型（docs/dynamic-workflow/presentation.md「The run card」）：
// 六个阶段，卡上自上而下排列；「铺开」九个子代理、卡上只内联三枚 + 一扇「+6」门，点门开侧板落在这一站；
// 「起草」「复核」循环两轮，起草行写「⟳ 2」；卡片不再横向滚动，也不再有檐、弧和流轨。
//
// 文件名带 `gray-always-on`：配置 mock 网关按文件名下发 alwaysOn，工作流工具才在工具集里。
// case-local 回放只决定模型调用；编译、确认窗、run 引擎、子代理会话、流水线与完成通知走产品链路。
// 两处运行态用受控流挂起：产出员的第二问与消化员的第一问同时挂着（两站都在跑，卡上并行可见）；
// 复核员第二轮挂着（循环第二轮，起草行写轮次）。断言做完再释放，不靠延时抢时序。
const RUN_NAME = "E2E 检查流水线";
const STATION_NAMES = ["铺开", "产出", "消化", "起草", "复核", "收尾"];
const CHECKERS = ["一", "二", "三", "四", "五", "六", "七", "八", "九"].map((n) => `检查员${n}`);
const FAILED_CHECKERS = CHECKERS.slice(3);

let runId = "";

interface DigestSnapshot {
  digest: { x: number; y: number; width: number; height: number; expanded: string | null };
  runStatus: string | null;
  stations: Array<{
    text: string;
    title: string;
    status: string;
    hole: string | null;
    fill: string | null;
    rounds: string | null;
    pills: number;
    morePills: number;
  }>;
  gaps: Array<{ count: string | null; placement: string | null; text: string }>;
  parallel: number;
  scroller: { scrollLeft: number; clientWidth: number; scrollWidth: number } | null;
}

/** 一次读出纵向卡上要断言的全部状态（失败时整份打进报错，便于对照截图）。 */
async function readDigest(id: string): Promise<DigestSnapshot | null> {
  return browser.execute((runIdArg: string) => {
    const digest = document.querySelector<HTMLElement>(
      `[data-workflow-run-digest="true"][data-workflow-run-id="${runIdArg}"]`,
    );
    if (digest === null) return null;
    const all = (selector: string, root: ParentNode = digest) =>
      Array.from(root.querySelectorAll<HTMLElement>(selector));
    const rect = digest.getBoundingClientRect();
    return {
      digest: {
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        expanded: digest.getAttribute("data-expanded"),
      },
      runStatus: digest.getAttribute("data-workflow-run-status"),
      stations: all('[data-testid="workflow-timeline-station"]').map((station) => ({
        text: station.textContent ?? "",
        title:
          station
            .querySelector('[data-testid="workflow-timeline-station-head"]')
            ?.getAttribute("title") ?? "",
        status: station.getAttribute("data-station-status") ?? "",
        hole: station.getAttribute("data-station-hole"),
        fill: station.getAttribute("data-fill"),
        rounds:
          station
            .querySelector('[data-testid="workflow-timeline-rounds"]')
            ?.getAttribute("title") ?? null,
        pills: station.querySelectorAll('[data-testid="workflow-agent-pill"]').length,
        morePills: Number(
          station.querySelector('[data-testid="workflow-digest-pills-more"]')
            ?.getAttribute("data-more-count") ?? 0,
        ),
      })),
      gaps: all('[data-testid="workflow-digest-gap"]').map((gap) => ({
        count: gap.getAttribute("data-gap-count"),
        placement: gap.getAttribute("data-gap-placement"),
        text: gap.textContent ?? "",
      })),
      parallel: all('[data-testid="workflow-digest-parallel"]').length,
      scroller: (() => {
        const scroller = digest.querySelector<HTMLElement>(
          '[data-testid="workflow-timeline-scroller"]',
        );
        return scroller === null
          ? null
          : {
              scrollLeft: scroller.scrollLeft,
              clientWidth: scroller.clientWidth,
              scrollWidth: scroller.scrollWidth,
            };
      })(),
    };
  }, id);
}

/** 轮询卡片直到满足条件；超时把最后一份快照写进日志。 */
async function waitForDigest(
  predicate: (snapshot: DigestSnapshot) => boolean,
  message: string,
  timeout = 120000,
): Promise<DigestSnapshot> {
  let last: DigestSnapshot | null = null;
  try {
    await browser.waitUntil(
      async () => {
        last = await readDigest(runId);
        return last !== null && predicate(last);
      },
      { timeout, interval: 250, timeoutMsg: message },
    );
  } catch (error) {
    console.log(`${message}\n最后一次纵向卡快照：${JSON.stringify(last)}`);
    throw error;
  }
  return last!;
}

describe("动态工作流 · 纵向卡窗口、名册门与循环", () => {
  before(async () => {
    await prepareV4ConversationE2E();
    // 断言中文文案：固定界面语言，不跟随宿主系统语言（容器里默认英文）。
    await pinE2ELocale("zh-CN");
  });
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("DWV-01 九人一站内联三枚药丸 + 「+6」门；点门打开侧板落到这一站，名单列全九人", async function () {
    this.timeout(300000);
    await sendV4Prompt("E2E_DWV_START 用工作流检查九项、流水线消化条目、起草复核两轮后定稿。");
    await waitForV4PermissionDialog();
    await approveV4Permission();

    await browser.waitUntil(
      async () =>
        (await getLatestUpstreamToolResultByToolCallId("toolu_dwv_create"))?.isError === false,
      { timeout: 60000, timeoutMsg: "CreateWorkflow 未执行成功" },
    );
    const toolResult = await getLatestUpstreamToolResultByToolCallId("toolu_dwv_create");
    const launched = /started in the background with ID: (\S+?)\./.exec(toolResult?.content ?? "");
    expect(launched).not.toBeNull();
    runId = launched![1]!;

    // 第一处挂起：产出员第二问与消化员第一问都挂着，两站都在跑。
    const live = await waitForDigest(
      (snapshot) =>
        snapshot.stations.length === 6 &&
        snapshot.stations[1]?.status === "running" &&
        snapshot.stations[2]?.status === "running" &&
        (snapshot.stations[0]?.morePills ?? 0) > 0,
      "产出 / 消化没有同时进入运行态，或「铺开」没有折成三枚药丸 + 门",
    );
    expect(live.runStatus).toBe("running");
    expect(
      await $(
        `[data-workflow-run-digest="true"][data-workflow-run-id="${runId}"] [data-testid="workflow-card-name"]`,
      ).getText(),
    ).toBe(RUN_NAME);
    expect(live.stations.map((station) => station.text)).toEqual(
      STATION_NAMES.map((name) => expect.stringContaining(name)),
    );

    // 九人一站的卡上只内联三枚药丸，余下六人是「+6」门（侧栏仍然钉五枚、门里列全部）。
    expect(live.stations[0]!.pills).toBe(3);
    expect(live.stations[0]!.morePills).toBe(6);
    // 站的灯按折叠规则：全部结算且有失败即 failed（脚本 catch 住不改变节点的结局）。
    expect(live.stations[0]!.status).toBe("failed");
    // 纵向卡没有横向滚动器、没有檐。
    expect(live.scroller).toBeNull();
    expect(live.gaps).toEqual([]);

    // 点「+6」：开 run 侧板、落到「铺开」、门打开，名单只列没钉住的四人，按失败、完成分组。
    await $(
      `[data-workflow-run-digest="true"][data-workflow-run-id="${runId}"] [data-testid="workflow-digest-pills-more"]`,
    ).click();
    const section = await $(
      '[data-testid="workflow-run-phases"] [data-testid="workflow-run-phase"][data-phase-open="true"]:has([data-testid="workflow-roster-more-row"][data-door="open"])',
    );
    await section.waitForExist({ timeout: 30000 });
    expect(await section.$('[data-testid="workflow-run-phase-toggle"]').getText()).toContain(
      "铺开",
    );
    const door = await section.$('[data-testid="workflow-roster-more-row"]');
    expect(await door.getAttribute("aria-expanded")).toBe("true");
    expect(await door.getAttribute("data-more-count")).toBe("4");
    const roll = await section.$('[data-testid="workflow-roster-roll"]');
    await roll.waitForExist({ timeout: 10000 });
    const pane = await browser.execute(() => {
      const root = document.querySelector(
        '[data-testid="workflow-run-phase"][data-phase-open="true"]:has([data-testid="workflow-roster-roll"])',
      );
      const names = (scope: string) =>
        Array.from(
          root?.querySelectorAll<HTMLElement>(`${scope} [data-testid="workflow-agent-pill"]`) ?? [],
        ).map((pill) => ({
          text: pill.textContent ?? "",
          status: pill.getAttribute("data-agent-status") ?? "",
        }));
      return {
        pins: names('[data-testid="workflow-roster-pins"]'),
        roll: names('[data-testid="workflow-roster-roll"]'),
        groups: Array.from(
          root?.querySelectorAll<HTMLElement>('[data-testid="workflow-roll-heading"]') ?? [],
        ).map((heading) => ({
          group: heading.getAttribute("data-roll-group"),
          // 人数与词分在两个 span 里（人数加粗），textContent 之间没有空格：去掉空白再比。
          text: (heading.textContent ?? "").replace(/\s+/g, ""),
        })),
      };
    });
    expect(pane.groups).toEqual([
      { group: "failed", text: "1个已失败" },
      { group: "done", text: "3个已完成" },
    ]);
    expect(pane.pins).toHaveLength(5);
    expect(pane.roll.map((pill) => pill.status)).toEqual(["failed", "done", "done", "done"]);
    // 钉住的五人加名单里的四人恰好是九位检查员，各出现一次。
    const listed = [...pane.pins, ...pane.roll].map(
      (pill) => CHECKERS.find((name) => pill.text.includes(name)) ?? pill.text,
    );
    expect([...listed].sort()).toEqual([...CHECKERS].sort());

    await releaseControlledReplay("dwv-produce-2");
    await releaseControlledReplay("dwv-digest-1");
  });

  it("DWV-02 循环第二轮：起草行写「⟳ 2」，运行中的复核行无需横向滚动即可见", async function () {
    this.timeout(300000);
    // 第二处挂起：复核员第二轮挂着，正在运行的是「复核」（下标 4）。
    const held = await waitForDigest(
      (snapshot) =>
        snapshot.stations[4]?.status === "running" &&
        snapshot.stations[3]?.rounds === "已到访 2 次",
      "复核没有进入第二轮运行态，或起草行没有写出轮次",
    );

    // 循环上的站写轮次（StationMeta 的 tooltip）：起草行说「已到访 2 次」。
    expect(held.stations[3]!.rounds).toBe("已到访 2 次");
    // 纵向卡六站全在窗口内，没有折叠行，也不再有横向滚动器 / 檐。
    expect(held.stations).toHaveLength(6);
    expect(held.gaps).toEqual([]);
    expect(held.scroller).toBeNull();
    // 运行中的行在卡内（不需要镜头 / 横向滚动）。
    expect(held.stations[4]!.status).toBe("running");
    expect(held.digest.expanded).toBe("true");

    await releaseControlledReplay("dwv-review-2");
    await waitForDigest((snapshot) => snapshot.runStatus === "completed", "run 没有到达完成态");
    await waitForV4AssistantMessageContaining("E2E_DWV_DONE", 120000);
  });
});
