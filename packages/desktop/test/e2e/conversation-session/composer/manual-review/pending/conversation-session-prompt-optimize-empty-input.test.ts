// 提示词优化：空正文点击只给出「请先输入提示词」提示，不进入 loading、不发起模型请求。
// 规格：docs/ui/composer-prompt-optimize.md（产品语义「可用条件」、验收场景 4）。
// 候选用例：按钮在空正文时必须保持可点击，原生 disabled 会吞掉点击和 tooltip，
// 用户看不到任何反馈。
import { TID_PROMPT_OPTIMIZE } from "@zcode/shared/test-ids";
import { clearAppData } from "#e2e/helpers/desktop-app";
import { waitForToastContaining } from "#e2e/helpers/conversation-session-toast";
import {
  getV4ComposerText,
  prepareV4ConversationE2E,
  setV4ComposerText,
} from "#e2e/helpers/v4-conversation";

const EMPTY_PROMPT_HINT = ["请先输入提示词", "Type a prompt before optimizing it"];

describe("v4 composer 提示词优化：空正文点击只提示", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("PO-EMPTY01：空正文点击优化按钮 → toast 提示且不发起请求", async () => {
    await prepareV4ConversationE2E();
    await setV4ComposerText("");
    expect(await getV4ComposerText()).toBe("");

    const optimize = await $(`[data-testid="${TID_PROMPT_OPTIMIZE}"]`);
    await optimize.waitForClickable({ timeout: 15000 });
    // 空正文不能被原生 disabled 掉：否则点击无反馈，也无法通过 tooltip 解释原因。
    expect(await optimize.getAttribute("disabled")).toBeNull();
    expect(await optimize.getAttribute("data-prompt-optimize-state")).toBe("idle");

    await optimize.click();

    await waitForToastContaining(EMPTY_PROMPT_HINT, "空正文点击提示词优化后没有出现提示");
    // 不执行优化：正文不变，按钮也不进入 loading。
    expect(await getV4ComposerText()).toBe("");
    expect(await optimize.getAttribute("data-prompt-optimize-state")).toBe("idle");
  });
});
