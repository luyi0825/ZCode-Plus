import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { chromium } from "playwright-core";

// Agent Bot 侧栏与群聊（docs/agent-bot-design.md §8.2/§8.5/§8.6）：
// 点 Bot 开会话、chevron 展开、右键菜单、选头像保存，以及群聊消息与 Bot 会话同一套画法。
test("agent bot sidebar interactions and group chat style", { timeout: 180000 }, async () => {
  const root = fileURLToPath(new URL("../../../../../../", import.meta.url));
  const entry = "/packages/ui/test/browser/manual-review/pending/agent-bot-sidebar-group.fixture.tsx";
  const artifacts = join(root, "packages/desktop/.e2e-artifacts/agent-bot-sidebar-group");
  await mkdir(artifacts, { recursive: true });
  const server = await createServer({
    root,
    configFile: false,
    plugins: [
      {
        name: "agent-bot-sidebar-group",
        configureServer(vite) {
          vite.middlewares.use(async (req, res, next) => {
            if (!req.url?.startsWith("/fixture?")) return next();
            res.setHeader("Content-Type", "text/html");
            res.end(
              await vite.transformIndexHtml(
                req.url,
                `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1" /></head><body><div id="root"></div><script type="module" src="${entry}"></script></body></html>`,
              ),
            );
          });
        },
      },
      react(),
      tailwindcss(),
    ],
    resolve: { alias: { "@": join(root, "packages/ui/src") } },
    optimizeDeps: { entries: [entry.slice(1)] },
    server: { host: "127.0.0.1", port: 0, hmr: false },
  });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch(
      process.env.CHROME_EXECUTABLE_PATH
        ? { executablePath: process.env.CHROME_EXECUTABLE_PATH }
        : { channel: "chrome" },
    );
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (error) => {
      errors.push(String(error));
      console.log("pageerror:", String(error));
    });
    page.on("console", (message) => {
      if (message.type() === "error") console.log("console.error:", message.text().slice(0, 500));
    });
    const calls = () => page.evaluate(() => window.__agentBotCalls.slice());
    const botRow = (id) => page.locator(`[data-testid="agent-bot-sidebar-bot-${id}"]`);
    const menuItem = (name) => page.getByRole("menuitem", { name, exact: true });

    await page.setViewportSize({ width: 1280, height: 800 });
    // 设置页把模型选择器等真实依赖拉进模块图，首轮 transform 约 30s+，goto 放宽到 90s。
    await page.goto(`${server.resolvedUrls.local[0]}fixture?theme=dark&locale=zh-CN`, {
      timeout: 90000,
    });
    await botRow("bot-a").waitFor();

    // 充实的两行：名称行右端是相对时间，第二行是最后一次会话内容（Markdown 标记不露出）；
    // 没有会话内容的 Bot 第二行回退为使命。
    assert.match(
      await botRow("bot-a").innerText(),
      /测试[\s\S]*分钟前[\s\S]*已处理完 昨晚的告警工单/,
    );
    assert.equal((await botRow("bot-a").innerText()).includes("*"), false);
    assert.match(await botRow("bot-b").innerText(), /研发工程师[\s\S]*负责代码问题的排查与修复。/);
    // 选过形象的 Bot 用选中的底色与表情；没选过的也有默认表情脸。
    const chosenAvatar = botRow("bot-b").locator("svg[data-expression]");
    assert.equal(await chosenAvatar.getAttribute("data-expression"), "focused");
    assert.equal(
      await chosenAvatar.locator("rect").first().evaluate((el) => getComputedStyle(el).fill),
      "rgb(60, 130, 246)",
    );
    assert.equal((await botRow("bot-a").locator("svg[data-expression]").count()) > 0, true);
    // 展开时管理入口常显（收起后才只在悬停时出现）。
    const manageOpacity = () =>
      page
        .locator('[data-testid="agent-bot-manage-open"]')
        .evaluate((el) => getComputedStyle(el.parentElement).opacity);
    assert.equal(await manageOpacity(), "1");

    // 整组可收起：点组头标题收起，再点展开；收起状态存本地存储，刷新后仍是收起的。
    const sectionToggle = page.locator('[data-testid="agent-bot-sidebar-section-toggle"]');
    await sectionToggle.click();
    // 收起带 300ms 的收起动画，动画结束后内容才卸载。
    await botRow("bot-a").waitFor({ state: "detached" });
    await page.reload();
    await sectionToggle.waitFor();
    assert.equal(await botRow("bot-a").count(), 0);
    await sectionToggle.click();
    await botRow("bot-a").waitFor();

    // 点 Bot 行 = 打开主聊天，不展开列表；行尾 chevron 才展开。
    await botRow("bot-a").click();
    assert.ok((await calls()).includes("openChat:bot-a:home"));
    assert.equal(await page.locator('aside >> text=主聊天').count(), 0);
    await page.locator('[data-testid="agent-bot-sidebar-bot-expand-bot-a"]').click();
    await page.locator('aside >> text=主聊天').waitFor();
    assert.equal(
      await page
        .locator('[data-testid="agent-bot-sidebar-bot-expand-bot-a"]')
        .getAttribute("aria-expanded"),
      "true",
    );
    // 会话子条目带自己的相对时间。
    assert.match(
      await page.locator('[data-testid="agent-bot-sidebar-chat-home"]').innerText(),
      /主聊天[\s\S]*分钟前/,
    );

    // 群聊与 Bot 平级：侧栏没有「群聊」分组行，群条目自己占一行并显示成员名单。
    assert.equal((await page.locator("aside").innerText()).includes("群聊"), false);
    const groupRow = page.locator('[data-testid="agent-bot-sidebar-group-g1"]');
    assert.match(await groupRow.innerText(), /测试群[\s\S]*研发工程师/);
    // 侧栏群条目用群自己的头像：色块 + 多人图标，和 Bot 的表情脸区分开。
    assert.equal(await page.locator("[data-group-avatar-cell]").count(), 0);
    assert.equal(await groupRow.locator("svg[data-expression]").count(), 0);
    assert.equal(await groupRow.locator("svg").count(), 1);

    // 群条目右键菜单与 Bot 行同一入口形式：重命名（行内）、新建话题、标记为已读、删除。
    // 群聊视图一打开就把群级未读清掉了，先把群置回未读再验「标记为已读」。
    await page.evaluate(() => window.__agentBotSetGroupUnread(true));
    await groupRow.click({ button: "right" });
    for (const label of ["重命名", "新建话题", "标记为已读", "删除"]) {
      await menuItem(label).waitFor();
    }
    await menuItem("重命名").click();
    const groupRenameInput = page.locator('input[aria-label="重命名"]');
    await groupRenameInput.fill("运维值班群");
    await groupRenameInput.press("Enter");
    assert.ok((await calls()).includes("updateGroup:g1:运维值班群"));
    assert.match(await groupRow.innerText(), /运维值班群/);
    // 未读时才有「标记为已读」；点过后群级未读清除，菜单里不再出现。
    await groupRow.click({ button: "right" });
    await menuItem("标记为已读").click();
    await groupRow.click({ button: "right" });
    assert.equal(await menuItem("标记为已读").count(), 0);
    await page.keyboard.press("Escape");
    await page.locator('[role="menu"]').waitFor({ state: "detached" });

    // 点群条目回到群聊视图（前面点 Bot 行时主区切到了 Bot 会话）。
    await groupRow.click();
    // 群聊页头不带头像。
    assert.equal(
      await page
        .locator('[data-testid="agent-bot-group-view"]')
        .evaluate((view) => view.firstElementChild.querySelector("svg") === null),
      true,
    );

    // 功能菜单只保留右键入口：行内没有「⋯」按钮。
    assert.equal(await page.locator('aside button[aria-label="更多操作"]').count(), 0);

    // 右键菜单：八项齐全。上一步已经打开过主聊天（未读随之清除），所以这里是「标记为未读」。
    await botRow("bot-a").click({ button: "right" });
    for (const label of ["重命名", "Bot 设置", "打开详情", "停用 Bot", "复制路径", "标记为未读", "删除"]) {
      await menuItem(label).waitFor();
    }

    // 行内重命名。
    await menuItem("重命名").click();
    const renameInput = page.locator('input[aria-label="重命名"]');
    await renameInput.fill("测试小助手");
    await renameInput.press("Enter");
    assert.match(await botRow("bot-a").innerText(), /测试小助手/);

    // 停用 / 启用。
    await botRow("bot-a").click({ button: "right" });
    await menuItem("停用 Bot").click();
    assert.ok((await calls()).includes("setEnabled:bot-a:false"));
    await botRow("bot-a").click({ button: "right" });
    await menuItem("启用 Bot").click();
    assert.ok((await calls()).includes("setEnabled:bot-a:true"));

    // 标记为未读 / 已读。
    await botRow("bot-a").click({ button: "right" });
    await menuItem("标记为未读").click();
    assert.ok((await calls()).includes("markUnread:bot-a"));
    await botRow("bot-a").click({ button: "right" });
    await menuItem("标记为已读").click();
    assert.ok((await calls()).includes("markAllRead:bot-a"));

    // Bot 设置在右侧主区打开（不再是弹窗）；ACP 后端时 MCP 区禁用。
    await botRow("bot-b").click({ button: "right" });
    await menuItem("Bot 设置").click();
    await page.locator('[data-testid="agent-bot-settings-view"]').waitFor();
    assert.equal(await page.locator('[data-testid="agent-bot-form-dialog"]').count(), 0);
    assert.equal(await page.locator('[data-testid="agent-bot-mcp-add"]').isDisabled(), true);

    // 设置页里选头像并保存，保存后进入该 Bot 的详情页。
    await page.getByRole("button", { name: "开心", exact: true }).click();
    await page.getByRole("button", { name: "#EB4699", exact: true }).click();
    await page.locator('[data-testid="agent-bot-settings-save"]').click();
    await page.locator('[data-testid="agent-bot-detail-view"]').waitFor();
    assert.ok((await calls()).includes("update:bot-b:happy:#EB4699:mcp0"));
    const updatedAvatar = botRow("bot-b").locator("svg[data-expression]");
    await updatedAvatar.waitFor();
    assert.equal(await updatedAvatar.getAttribute("data-expression"), "happy");
    assert.equal(
      await updatedAvatar.locator("rect").first().evaluate((el) => getComputedStyle(el).fill),
      "rgb(235, 70, 153)",
    );

    // 内置后端的 Bot：MCP 可用，添加命令服务器（含环境变量）并保存。
    await botRow("bot-a").click({ button: "right" });
    await menuItem("Bot 设置").click();
    await page.locator('[data-testid="agent-bot-settings-view"]').waitFor();
    await page.locator('[data-testid="agent-bot-mcp-add"]').click();
    await page.getByLabel("服务器名称", { exact: true }).fill("fs");
    await page.getByLabel("命令与参数", { exact: true }).fill("npx -y server-fs /tmp");
    await page.getByLabel("环境变量", { exact: true }).fill("TOKEN=abc");
    await page.screenshot({ path: join(artifacts, "settings-zh-CN-dark.png") });
    await page.locator('[data-testid="agent-bot-settings-save"]').click();
    await page.locator('[data-testid="agent-bot-detail-view"]').waitFor();
    assert.ok((await calls()).includes("update:bot-a:default:auto:mcp1"));

    // 回到群聊视图（点侧栏的群条目）。
    await groupRow.click();
    await page.locator("main form textarea").waitFor();

    // 群聊：成员发言没有气泡底色；直接回复不带「回复」小字；隔着别的消息才带。
    const direct = page.locator("div.pl-6").filter({ hasText: "有什么需要我协助的吗？" });
    assert.equal((await direct.innerText()).trim(), "有什么需要我协助的吗？");
    assert.equal(
      await direct.evaluate((el) => getComputedStyle(el).backgroundColor),
      "rgba(0, 0, 0, 0)",
    );
    const interleaved = page.locator("div.pl-6").filter({ hasText: "先回答第一个" });
    assert.match(await interleaved.innerText(), /回复 @研发工程师 你好/);
    // 同一成员连发的一条不再重复名字行。
    const stacked = page.locator("div.pl-6").filter({ hasText: "继续补充" });
    assert.equal(await stacked.evaluate((el) => el.parentElement.innerText.trim()), "继续补充");
    // 派发失败的占位结算为「处理失败」，不永久挂起。
    await page.locator("div.pl-6").filter({ hasText: "处理失败，未能给出回答。" }).waitFor();

    // 输入盒与消息列同宽、左边缘对齐。
    const aligned = await page.evaluate(() => {
      const column = document.querySelector("main .overflow-y-auto > div");
      const box = document.querySelector('[data-testid="agent-bot-composer-box"]');
      return Math.abs(column.getBoundingClientRect().left - box.getBoundingClientRect().left) < 1;
    });
    assert.equal(aligned, true);

    // 发送群消息：@ 成员高亮，内容交给群服务（带话题 id）。
    const textarea = page.locator("main form textarea");
    await textarea.fill("@研发工程师 新任务");
    await textarea.press("Enter");
    assert.ok((await calls()).includes("postMessage:g1:home:@研发工程师 新任务"));
    // 派活即出现「正在工作…」占位，这一轮结束后原地变成回答正文。
    await page.locator("div.pl-6").filter({ hasText: "正在工作…" }).waitFor();
    await page.locator("div.pl-6").filter({ hasText: "收到，马上处理。" }).waitFor();

    // 回复目标：默认第一个成员；三态切换，模型选择器只在「单个内置成员」时可用。
    const replyTrigger = page.locator('[data-testid="agent-bot-reply-target"]');
    assert.match(await replyTrigger.innerText(), /测试小助手/);
    await replyTrigger.click();
    for (const name of ["测试小助手", "研发工程师", "所有 bots", "仅在被提及时"]) {
      await page.getByRole("menuitemradio", { name, exact: true }).waitFor();
    }
    await page.getByRole("menuitemradio", { name: "仅在被提及时", exact: true }).click();
    await page.keyboard.press("Escape");
    await page.locator('[role="menu"]').waitFor({ state: "detached" });
    assert.match(await replyTrigger.innerText(), /仅在被提及时/);
    assert.ok((await calls()).includes("setReplyTarget:mentions"));
    const modelButton = page.locator('[data-testid="agent-bot-group-model"]');
    assert.equal(await modelButton.isDisabled(), true);
    await replyTrigger.click();
    await page.getByRole("menuitemradio", { name: "所有 bots", exact: true }).click();
    await page.keyboard.press("Escape");
    await page.locator('[role="menu"]').waitFor({ state: "detached" });
    assert.ok((await calls()).includes("setReplyTarget:all"));
    assert.equal(await modelButton.isDisabled(), true);
    await replyTrigger.click();
    await page.getByRole("menuitemradio", { name: "研发工程师", exact: true }).click();
    await page.keyboard.press("Escape");
    await page.locator('[role="menu"]').waitFor({ state: "detached" });
    assert.equal(await modelButton.isDisabled(), true);
    await replyTrigger.click();
    await page.getByRole("menuitemradio", { name: "测试小助手", exact: true }).click();
    await page.keyboard.press("Escape");
    await page.locator('[role="menu"]').waitFor({ state: "detached" });
    assert.equal(await modelButton.isDisabled(), false);

    // 改模型：选中后调用 session/setModel，触发器显示会话返回的当前模型。
    await modelButton.click();
    // 模型项在供应商子菜单里，先展开组。
    await page.getByText("测试供应商", { exact: true }).hover();
    await page.getByText("kimi-k2-thinking", { exact: true }).click();
    assert.ok((await calls()).includes("setModel:task-group-bot-a:kimi-k2-thinking"));
    await modelButton.filter({ hasText: "kimi-k2-thinking" }).waitFor();

    // 话题：chevron 展开主聊天；「+」新建话题并打开空消息流；首条消息自动命名；切回主聊天旧消息还在。
    await page.locator('[data-testid="agent-bot-sidebar-group-expand-g1"]').click();
    await page.locator('[data-testid="agent-bot-sidebar-thread-g1-home"]').waitFor();
    await page.locator('[data-testid="agent-bot-sidebar-group-new-thread-g1"]').click();
    assert.ok((await calls()).includes("createThread:g1:thread-1"));
    await page.locator('[data-testid="agent-bot-sidebar-thread-g1-thread-1"]').waitFor();
    assert.match(await page.locator("main").innerText(), /新话题/);
    await textarea.fill("排查线上告警");
    await textarea.press("Enter");
    assert.ok((await calls()).includes("postMessage:g1:thread-1:排查线上告警"));
    // 首条消息自动命名经快照广播刷新，等它出现再断言。
    await page
      .locator('[data-testid="agent-bot-sidebar-thread-g1-thread-1"]')
      .filter({ hasText: "排查线上告警" })
      .waitFor();
    await page.locator('[data-testid="agent-bot-sidebar-thread-g1-home"]').click();
    await page.locator("div.pl-6").filter({ hasText: "有什么需要我协助的吗？" }).waitFor();
    // 切回主聊天后，模型选择器恢复显示该会话的当前模型。
    await modelButton.filter({ hasText: "kimi-k2-thinking" }).waitFor();

    // 话题 tab 条与 Bot 会话 tab 条同款：当前话题高亮；固定后排最前；× 只从 tab 条收起，侧栏仍能打开它。
    const threadTabs = page.locator('[data-testid="agent-bot-group-thread-tab-bar"] [role="tab"]');
    assert.deepEqual(await threadTabs.allInnerTexts(), ["主聊天", "排查线上告警"]);
    assert.equal(
      await page
        .locator('[data-testid="agent-bot-group-thread-tab-home"]')
        .getAttribute("aria-selected"),
      "true",
    );
    const topicTab = page.locator('[data-testid="agent-bot-group-thread-tab-thread-1"]').locator("..");
    await topicTab.hover();
    await topicTab.getByRole("button", { name: "固定话题" }).click();
    assert.ok((await calls()).includes("setThreadPinned:g1:thread-1:true"));
    await threadTabs.first().filter({ hasText: "排查线上告警" }).waitFor();
    await topicTab.getByRole("button", { name: "收起此话题" }).click();
    await page
      .locator('[data-testid="agent-bot-group-thread-tab-thread-1"]')
      .waitFor({ state: "detached" });
    assert.equal(await threadTabs.count(), 1);
    assert.equal(await page.locator('[data-testid="agent-bot-sidebar-thread-g1-thread-1"]').count(), 1);
    await page.locator('[data-testid="agent-bot-sidebar-thread-g1-thread-1"]').click();
    await page.locator('[data-testid="agent-bot-group-thread-tab-thread-1"]').waitFor();
    await page
      .locator('[data-testid="agent-bot-group-thread-tab-bar"]')
      .getByRole("button", { name: "新建话题" })
      .click();
    assert.ok((await calls()).includes("createThread:g1:thread-2"));

    // tab 条与侧栏同源：打开 bot-a 主聊天，两边都是「主聊天 + 测试群」两个会话。
    await botRow("bot-a").click();
    await page.locator('[data-testid="agent-bot-chat-tab-bar"]').waitFor();
    const tabs = page.locator('[data-testid="agent-bot-chat-tab-bar"] [role="tab"]');
    assert.equal(await tabs.count(), 2);
    const sidebarChats = page.locator('[data-testid^="agent-bot-sidebar-chat-"]');
    assert.equal(await sidebarChats.count(), 2);

    // tab 上关掉「测试群」：两边同步只剩主聊天；侧栏不出现任何收起名单。
    const groupTab = page.locator('[data-testid="agent-bot-chat-tab-bar"] > div').filter({ hasText: "测试群" });
    await groupTab.getByRole("button", { name: "隐藏此标签页" }).click();
    assert.equal(await tabs.count(), 1);
    assert.equal(await sidebarChats.count(), 1);
    assert.equal(
      await page.locator('[data-testid="agent-bot-sidebar-hidden-toggle-bot-a"]').count(),
      0,
    );
    assert.equal((await page.locator("aside").innerText()).includes("已隐藏"), false);

    // 从 Bot 详情页「会话」页签打开被收起的会话：tab 条与侧栏同步恢复两个。
    await botRow("bot-a").click({ button: "right" });
    await menuItem("打开详情").click();
    await page.locator('[data-testid="agent-bot-detail-view"]').waitFor();
    await page.getByRole("tab", { name: /会话/ }).click();
    await page
      .locator('[data-testid="agent-bot-detail-view"]')
      .getByRole("button", { name: /测试群/ })
      .click();
    await page.locator('[data-testid="agent-bot-chat-tab-bar"]').waitFor();
    assert.equal(await tabs.count(), 2);
    assert.equal(await sidebarChats.count(), 2);

    // 新建会话同时出现在两边。
    await page.locator('[data-testid="agent-bot-chat-tab-bar"]').getByRole("button", { name: "新建会话" }).click();
    await page.locator('[data-testid="agent-bot-chat-tab-bar"] [role="tab"]').nth(2).waitFor();
    assert.equal(await tabs.count(), 3);
    assert.equal(await sidebarChats.count(), 3);

    await page.screenshot({ path: join(artifacts, "sidebar-group-zh-CN-dark.png") });
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await server.close();
  }
});
