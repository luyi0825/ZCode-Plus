import {
  TID_CHAT_CONTEXT_COMPACT_BUTTON,
  TID_CHAT_CONTEXT_COMPACT_REQUEST_INPUT,
  TID_CHAT_CONTEXT_USAGE_TRIGGER,
} from "@zcode/shared/test-ids";
import { clearAppData } from "#e2e/helpers/desktop-app";
import {
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4ComposerText,
  waitForV4ConversationState,
} from "#e2e/helpers/v4-conversation";
import {
  buildReadonlyToolPrompt,
  ensureReadonlyToolFixtureFile,
} from "#e2e/helpers/conversation-session-readonly-tool";
import {
  countUpstreamRequestsContainingAll,
  waitForUpstreamRequestContaining,
} from "#e2e/helpers/conversation-session-network";
import { waitForCompactMarkerStatus } from "#e2e/helpers/conversation-session-compact";
import { sel } from "#e2e/helpers/selectors";

const COMPACT_REQUEST_SENTINEL = "CRITICAL: Respond with TEXT ONLY";

describe("会话区 Compact Panel Entry E2E", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("context 面板的压缩入口：填写要求后点击，摘要请求带上要求并完成手动压缩", async function () {
    this.timeout(240000);

    await prepareV4ConversationE2E();
    await ensureReadonlyToolFixtureFile();

    // 原因：与 compact-actions 相同，两轮带 readonly tool_result 的历史让手动压缩进入真实摘要，
    // 短纯文本历史会被判定为无需压缩，导致只测到 no-op。
    const runId = Date.now();
    for (const phase of ["ONE", "TWO"]) {
      const marker = `E2E_COMPACT_PANEL_ENTRY_PREP_${phase}_${runId}`;
      await sendV4Prompt(buildReadonlyToolPrompt(marker));
      await waitForV4ComposerText("", `压缩入口预置第 ${phase} 轮发送后输入框没有清空`);
      await waitForUpstreamRequestContaining(marker);
      await waitForV4ConversationState(
        (snapshot) => snapshot.state === "idle" && snapshot.queueCount === 0,
        `压缩入口预置第 ${phase} 轮没有完成`,
        90000,
      );
    }

    const instruction = `E2E_COMPACT_PANEL_ENTRY_FOCUS_${runId}`;
    const requestsBefore = await countUpstreamRequestsContainingAll([
      COMPACT_REQUEST_SENTINEL,
      instruction,
    ]);

    await $(sel(TID_CHAT_CONTEXT_USAGE_TRIGGER)).moveTo();
    const requestInput = await $(sel(TID_CHAT_CONTEXT_COMPACT_REQUEST_INPUT));
    await requestInput.waitForDisplayed({
      timeout: 10000,
      timeoutMsg: "context 面板没有出现压缩要求输入框",
    });
    await requestInput.setValue(instruction);
    await (await $(sel(TID_CHAT_CONTEXT_COMPACT_BUTTON))).click();

    await browser.waitUntil(
      async () =>
        (await countUpstreamRequestsContainingAll([COMPACT_REQUEST_SENTINEL, instruction])) ===
        requestsBefore + 1,
      { timeout: 30000, timeoutMsg: "没有捕获到带上要求的 compact 摘要请求" },
    );
    const completed = await waitForCompactMarkerStatus("completed", "manual");
    expect(completed.inputId).toBeTruthy();
    await waitForV4ConversationState(
      (snapshot) => snapshot.state === "idle" && snapshot.queueCount === 0,
      "面板入口触发压缩后没有回到空闲",
      120000,
    );
  });
});
