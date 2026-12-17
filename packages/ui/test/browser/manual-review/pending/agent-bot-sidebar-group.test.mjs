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
    cacheDir: join(artifacts, "vite-cache"),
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
    const tab = (name) => page.getByRole("tab", { name, exact: true });

    await page.setViewportSize({ width: 1280, height: 800 });
    // 设置页把模型选择器等真实依赖拉进模块图，首轮 transform 约 30s+，goto 放宽到 90s。
    await page.goto(`${server.resolvedUrls.local[0]}fixture?theme=dark&locale=zh-CN`, {
      timeout: 90000,
    });
    await botRow("bot-a").waitFor();

    // 设置 › Agent 能力 › Bot（§8.3.1）：记忆自动进化的全局开关默认关闭，打开后单个 Bot 的
    // 「跟随全局」旁注随之变成「当前：开启」。
    await page.goto(`${server.resolvedUrls.local[0]}fixture?theme=dark&locale=zh-CN&view=settings`);
    const memorySwitch = page.locator('[data-testid="settings-agent-bot-memory-evolution"]');
    await memorySwitch.waitFor();
    assert.equal(await memorySwitch.getAttribute("aria-checked"), "false");
    // Bot 界面不再出现「后端」：那一行叫「新建 Bot 使用的智能体」（§8.3.1）。
    const section = page.locator('[data-testid="settings-agent-bot"]');
    assert.doesNotMatch(await section.innerText(), /后端/);
    assert.match(await section.innerText(), /新建 Bot 使用的智能体/);
    // 「进化模型」不随总开关变灰：开关没开也能选，默认跟随当前模型并显示是哪个模型。
    const evolutionModel = page.locator('[data-testid="settings-agent-bot-evolution-model"]');
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="settings-agent-bot-evolution-model"]');
      return el instanceof HTMLButtonElement && !el.disabled;
    });
    assert.match(await evolutionModel.innerText(), /跟随当前模型（deepseek-v4-flash）/);
    await memorySwitch.click();
    assert.equal(await memorySwitch.getAttribute("aria-checked"), "true");
    // 选一个具体模型立即保存。
    await evolutionModel.click();
    // 夹具里的供应商没有账号接入信息，模型收在供应商子菜单里（真实应用里直接列出）；
    // 选项文字是模型 ID。
    await page.getByRole("menuitem", { name: "测试供应商", exact: true }).click();
    await page.getByText("deepseek-v4-flash", { exact: true }).first().click();
    await page.waitForFunction(() =>
      window.__agentBotCalls.some((call) => call.includes("deepseek-v4-flash")),
    );
    assert.match(await evolutionModel.innerText(), /deepseek-v4-flash/);
    // 「进化思考程度」：候选取决于进化模型，改了立即保存（夹具里是 low / high 两档）。
    await page.locator('[data-testid="settings-agent-bot-evolution-thought"]').click();
    await page.getByRole("option").last().click();
    await page.waitForFunction(() =>
      window.__agentBotCalls.includes("updateSettings:thought:high"),
    );
    // 等选择框的文字切换动画结束再截图。
    await page.waitForTimeout(600);
    await page.screenshot({ path: join(artifacts, "settings-memory-evolution.png") });
    await botRow("bot-a").click({ button: "right" });
    await menuItem("Bot 设置").click();
    await tab("记忆").click();
    // 右键菜单偶尔不自动关，会把页面标成 aria-hidden，role 查询会落空：这一步用 CSS 定位。
    const inheritLabel = page
      .locator('[aria-label="记忆自动进化"] label')
      .first();
    await inheritLabel.waitFor();
    // 旁注要等设置快照广播刷新后才变成「开启」。
    await inheritLabel.filter({ hasText: "开启" }).waitFor();
    assert.equal(await inheritLabel.locator("input").isChecked(), true);

    // 回到基础画面继续。
    await page.goto(`${server.resolvedUrls.local[0]}fixture?theme=dark&locale=zh-CN`);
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

    // Bot 行悬停资料卡：头像、名称、状态、最近动态与主聊天入口；卡片本身可以直接操作。
    await botRow("bot-a").hover();
    const botHoverCard = page.locator('[data-testid="agent-bot-hover-card-bot-a"]');
    await botHoverCard.waitFor();
    assert.match(await botHoverCard.innerText(), /测试[\s\S]*空闲[\s\S]*已处理完 昨晚的告警工单/);
    assert.equal(await botHoverCard.locator('svg[data-expression]').count(), 1);
    await page.screenshot({ path: join(artifacts, "sidebar-bot-hover-card.png") });
    await page.locator('[data-testid="agent-bot-hover-home-bot-a"]').click();
    await botHoverCard.waitFor({ state: "detached" });
    assert.ok((await calls()).includes("openChat:bot-a:home"));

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

    // 群条目右键菜单与 Bot 行同一入口形式：重命名（行内）、群成员配置、新建话题、标记为已读、删除。
    // 群聊视图一打开就把群级未读清掉了，先把群置回未读再验「标记为已读」。
    await page.evaluate(() => window.__agentBotSetGroupUnread(true));
    await groupRow.click({ button: "right" });
    for (const label of ["重命名", "群成员配置", "新建话题", "标记为已读", "删除"]) {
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

    // 群成员配置：新增运维、移除研发；少于 2 个时拒绝保存；随后恢复原成员供后续用例使用。
    await groupRow.click({ button: "right" });
    await menuItem("群成员配置").click();
    const membersDialog = page.locator('[data-testid="agent-bot-group-dialog"]');
    await membersDialog.waitFor();
    const memberCheckbox = (name) => membersDialog.getByRole("checkbox", { name, exact: true });
    assert.equal(await memberCheckbox("测试").isChecked(), true);
    assert.equal(await memberCheckbox("研发工程师").isChecked(), true);
    assert.equal(await memberCheckbox("运维工程师").isChecked(), false);
    await memberCheckbox("运维工程师").click();
    await memberCheckbox("研发工程师").click();
    await page.screenshot({ path: join(artifacts, "group-members-config.png") });
    await membersDialog.getByRole("button", { name: "保存成员", exact: true }).click();
    await membersDialog.waitFor({ state: "detached" });
    assert.ok((await calls()).includes("updateGroup:g1:members:bot-a,bot-c"));
    assert.match(await groupRow.innerText(), /运维工程师/);
    assert.doesNotMatch(await groupRow.innerText(), /研发工程师/);

    await groupRow.click({ button: "right" });
    await menuItem("群成员配置").click();
    await membersDialog.waitFor();
    assert.equal(await memberCheckbox("研发工程师").isChecked(), false);
    assert.equal(await memberCheckbox("运维工程师").isChecked(), true);
    await memberCheckbox("运维工程师").click();
    await membersDialog.getByRole("button", { name: "保存成员", exact: true }).click();
    await membersDialog.getByRole("alert").filter({ hasText: "请至少选择 2 个成员" }).waitFor();
    assert.equal((await calls()).filter((call) => call.startsWith("updateGroup:g1:members:")).length, 1);
    await memberCheckbox("研发工程师").click();
    await membersDialog.getByRole("button", { name: "保存成员", exact: true }).click();
    await membersDialog.waitFor({ state: "detached" });
    assert.ok((await calls()).includes("updateGroup:g1:members:bot-a,bot-b"));
    assert.match(await groupRow.innerText(), /研发工程师/);
    assert.doesNotMatch(await groupRow.innerText(), /运维工程师/);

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

    // Bot 设置在右侧主区打开（不再是弹窗），分四个页签，打开时停在「基本」。
    await botRow("bot-b").click({ button: "right" });
    await menuItem("Bot 设置").click();
    await page.locator('[data-testid="agent-bot-settings-view"]').waitFor();
    assert.equal(await page.locator('[data-testid="agent-bot-form-dialog"]').count(), 0);
    assert.equal(await tab("基本").getAttribute("aria-selected"), "true");
    // 四个页签在视口内一行排开。
    for (const name of ["基本", "模型", "能力", "记忆"]) {
      const box = await tab(name).boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= 1280, `「${name}」页签超出视口`);
    }
    // 「基本」只有名称、工作区、头像、使命；MCP 在「能力」页签里。
    assert.equal(await page.locator('[data-testid="agent-bot-mcp-add"]').count(), 0);
    await page.screenshot({ path: join(artifacts, "settings-tab-basic.png") });
    await tab("模型").click();
    await page.screenshot({ path: join(artifacts, "settings-tab-model.png") });
    // ACP 后端时 MCP 区禁用。
    await tab("能力").click();
    assert.equal(await page.locator('[data-testid="agent-bot-mcp-add"]').isDisabled(), true);
    await page.screenshot({ path: join(artifacts, "settings-tab-capabilities.png") });
    // 「记忆」：记忆自动进化默认跟随全局（旁注全局开关当前为关闭）；选「开启」后随保存一起提交。
    await tab("记忆").click();
    const memoryRadio = (name) => page.getByRole("radio", { name, exact: true });
    assert.equal(await memoryRadio("跟随全局（当前：关闭）").isChecked(), true);
    await page.screenshot({ path: join(artifacts, "settings-tab-memory.png") });
    await memoryRadio("开启").click();
    assert.equal(await memoryRadio("开启").isChecked(), true);
    // 「立即进化」随进化开启变为可用；记忆卡显示预览与条数，点立即进化记账。
    await page.locator('[data-testid="agent-bot-memory-evolve"]').waitFor();
    assert.equal(await page.locator('[data-testid="agent-bot-memory-evolve"]').isDisabled(), false);
    assert.equal(await page.locator('[data-testid="agent-bot-memory-card"] .card-mem-row').count(), 3);
    await page.locator('[data-testid="agent-bot-memory-evolve"]').click();
    assert.ok((await calls()).includes("evolve:bot-b"));

    // 回到「基本」选头像并保存，保存后进入该 Bot 的详情页。
    await tab("基本").click();
    await page.getByRole("button", { name: "开心", exact: true }).click();
    await page.getByRole("button", { name: "#EB4699", exact: true }).click();
    await page.locator('[data-testid="agent-bot-settings-save"]').click();
    await page.locator('[data-testid="agent-bot-detail-view"]').waitFor();
    assert.ok((await calls()).includes("update:bot-b:happy:#EB4699:mcp0:memtrue"));
    const updatedAvatar = botRow("bot-b").locator("svg[data-expression]");
    await updatedAvatar.waitFor();
    assert.equal(await updatedAvatar.getAttribute("data-expression"), "happy");
    assert.equal(
      await updatedAvatar.locator("rect").first().evaluate((el) => getComputedStyle(el).fill),
      "rgb(235, 70, 153)",
    );

    // 重新打开设置，「记忆」里仍是「开启」。
    await botRow("bot-b").click({ button: "right" });
    await menuItem("Bot 设置").click();
    await page.locator('[data-testid="agent-bot-settings-view"]').waitFor();
    await tab("记忆").click();
    assert.equal(await memoryRadio("开启").isChecked(), true);

    // 内置后端的 Bot：名称留空时点保存，自动切回「基本」并提示。
    await botRow("bot-a").click({ button: "right" });
    await menuItem("Bot 设置").click();
    await page.locator('[data-testid="agent-bot-settings-view"]').waitFor();
    const nameInput = page.getByLabel("名称", { exact: true });
    await nameInput.fill("");
    await tab("模型").click();
    await page.locator('[data-testid="agent-bot-settings-save"]').click();
    assert.equal(await tab("基本").getAttribute("aria-selected"), "true");
    await page.getByRole("alert").filter({ hasText: "名称必填" }).waitFor();
    await nameInput.fill("测试");
    await tab("能力").click();
    // 技能收进选择浮层，已选项在页面上保留紧凑清单；保存仍走同一个 Bot 草稿。
    await page.getByRole("button", { name: "选择技能", exact: true }).click();
    await page.getByRole("checkbox", { name: /代码审查/ }).click();
    await page.keyboard.press("Escape");
    const selectedSkills = page.locator('[data-testid="agent-bot-skills-selected"]');
    await selectedSkills.waitFor();
    assert.match(await selectedSkills.innerText(), /code-review/);
    // MCP 可用：添加命令服务器（含环境变量）并保存。
    await page.locator('[data-testid="agent-bot-mcp-add"]').click();
    await page.getByLabel("服务器名称", { exact: true }).fill("fs");
    await page.getByLabel("命令与参数", { exact: true }).fill("npx -y server-fs /tmp");
    await page.getByLabel("环境变量", { exact: true }).fill("TOKEN=abc");
    await page.screenshot({ path: join(artifacts, "settings-zh-CN-dark.png") });
    await page.locator('[data-testid="agent-bot-settings-save"]').click();
    await page.locator('[data-testid="agent-bot-detail-view"]').waitFor();
    assert.ok((await calls()).includes("update:bot-a:default:auto:mcp1:meminherit"));
    assert.ok((await calls()).includes("updateSkills:bot-a:code-review"));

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

    // 回复目标：默认第一个成员；三态切换，所有 bots 隐藏模型选择器，其余目标按成员条件决定可用性。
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
    await modelButton.waitFor({ state: "detached" });
    assert.equal(await modelButton.count(), 0);
    await page.screenshot({ path: join(artifacts, "group-reply-all.png") });
    await replyTrigger.click();
    await page.getByRole("menuitemradio", { name: "研发工程师", exact: true }).click();
    await page.keyboard.press("Escape");
    await page.locator('[role="menu"]').waitFor({ state: "detached" });
    await modelButton.waitFor();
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

    // 详情页会话行显示相对时间；从详情页打开被收起的会话后，tab 条与侧栏同步恢复。
    // 右键后的资料卡会遮挡页签，这里用 DOM 事件隔离浮层时序。
    await botRow("bot-a").dispatchEvent("contextmenu");
    await menuItem("打开详情").evaluate((element) => element.click());
    await page.locator('[data-testid="agent-bot-detail-view"]').waitFor();
    await page.getByRole("tab", { name: /会话/ }).click();
    const detailView = page.locator('[data-testid="agent-bot-detail-view"]');
    const detailHomeChat = detailView.getByRole("button", { name: /主聊天/ });
    assert.match(await detailHomeChat.innerText(), /2分钟前/);
    const detailGroupChat = detailView.getByRole("button", { name: /测试群/ });
    assert.match(await detailGroupChat.innerText(), /昨天/);
    const timeBox = await detailHomeChat.getByText("2分钟前", { exact: true }).boundingBox();
    const rowBox = await detailHomeChat.boundingBox();
    assert.ok(
      timeBox && rowBox && timeBox.width > 0 && timeBox.x + timeBox.width <= rowBox.x + rowBox.width,
    );
    await page.screenshot({ path: join(artifacts, "detail-chats-relative-time.png") });
    await detailGroupChat.click();
    await page.locator('[data-testid="agent-bot-chat-tab-bar"]').waitFor();
    assert.equal(await tabs.count(), 2);
    assert.equal(await sidebarChats.count(), 2);

    // 新建会话同时出现在两边。
    await page.locator('[data-testid="agent-bot-chat-tab-bar"]').getByRole("button", { name: "新建会话" }).click();
    await page.locator('[data-testid="agent-bot-chat-tab-bar"] [role="tab"]').nth(2).waitFor();
    assert.equal(await tabs.count(), 3);
    assert.equal(await sidebarChats.count(), 3);

    await page.screenshot({ path: join(artifacts, "sidebar-group-zh-CN-dark.png") });

    // 新建记录追加在数据末尾，但详情页按 updatedAt 倒序：新会话 > 主聊天 > 昨天的群会话。
    await botRow("bot-a").dispatchEvent("contextmenu");
    await menuItem("打开详情").evaluate((element) => element.click());
    await page.locator('[data-testid="agent-bot-detail-view"]').waitFor();
    await page.getByRole("tab", { name: /会话/ }).click();
    const orderedChatRows = page.locator(
      '[data-testid="agent-bot-detail-view"] [data-slot="tabs-content"][data-state="active"] > button',
    );
    assert.equal(await orderedChatRows.count(), 3);
    assert.match(await orderedChatRows.nth(0).innerText(), /新会话/);
    assert.match(await orderedChatRows.nth(1).innerText(), /主聊天/);
    assert.match(await orderedChatRows.nth(2).innerText(), /测试群/);
    await page.screenshot({ path: join(artifacts, "detail-chats-latest-first.png") });
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await server.close();
  }
});
