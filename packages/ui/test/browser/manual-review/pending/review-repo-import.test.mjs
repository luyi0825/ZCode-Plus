// IMPORT-01 浏览器验收（2026-12-04）：列表 = 我添加的清单 + 从项目导入。
// 直跑：node --test packages/ui/test/browser/manual-review/pending/review-repo-import.test.mjs
import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { chromium } from "playwright-core";

const root = fileURLToPath(new URL("../../../../../../", import.meta.url));
const entry =
  "/packages/ui/test/browser/manual-review/pending/review-repo-import.fixture.tsx";
const artifacts = join(root, "packages/desktop/.e2e-artifacts/review-repo-import");
let server, browser, page, origin;
const screenshot = (name) =>
  page.screenshot({ path: join(artifacts, name), fullPage: true });

before(async () => {
  await mkdir(artifacts, { recursive: true });
  server = await createServer({
    root,
    configFile: false,
    plugins: [
      react(),
      tailwindcss(),
      {
        name: "review-repo-import-fixture",
        configureServer(vite) {
          vite.middlewares.use(async (req, res, next) => {
            if (req.url?.startsWith("/fixture")) {
              res.setHeader("Content-Type", "text/html");
              res.end(
                await vite.transformIndexHtml(
                  req.url,
                  `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1" /></head><body style="margin:0"><div id="root"></div><script type="module" src="${entry}"></script></body></html>`,
                ),
              );
            } else next();
          });
        },
      },
    ],
    resolve: { alias: { "@": `${root}packages/ui/src` } },
    optimizeDeps: { entries: [entry.slice(1)] },
    server: { host: "127.0.0.1", port: 0, hmr: false },
  });
  await server.listen();
  origin = server.resolvedUrls.local[0];
  browser = await chromium.launch(
    process.env.CHROME_EXECUTABLE_PATH
      ? { executablePath: process.env.CHROME_EXECUTABLE_PATH }
      : { channel: "chrome" },
  );
  const context = await browser.newContext({ viewport: { width: 1500, height: 1200 } });
  page = await context.newPage();
  await page.goto(`${origin}fixture`);
  await page.waitForSelector('[data-testid="removed-log"]');
});

after(async () => {
  await browser?.close();
  await server?.close();
});

test("A. buildRepoGroups：列表 = 我添加的清单（纯本地不立卡 / 合并 / 去重 / 远程兜底）", async () => {
  const keys = JSON.parse(await page.textContent('[data-testid="build-keys"]'));
  assert.equal(keys.length, 2, `应只剩合并卡 + 纯远程卡，实际：${JSON.stringify(keys)}`);
  assert.equal(keys[0], "local:D:/ws/alpha", "命中注册表的本地克隆应合并为合并卡");
  assert.ok(
    String(keys[1]).startsWith("remote:"),
    `未命中本地克隆的注册条目应为纯远程卡，实际：${keys[1]}`,
  );
  const merged = JSON.parse(await page.textContent('[data-testid="build-merged"]'));
  assert.deepEqual(merged, ["git.n.xiaomi.com/mit/alpha", null], "合并卡应带 remotePath 标记");
  const names = JSON.parse(await page.textContent('[data-testid="build-names"]'));
  assert.deepEqual(names, ["alpha", "beta"], "同身份第二克隆应被去重，远程卡名取仓库名");
  await screenshot("a-build-rule.png");
});

test("B. 移除门控：合并卡/远程卡有移除项，纯本地卡没有；点击生效", async () => {
  const cardOf = (name) => page.locator('div[role="button"]', { hasText: name });

  // 纯本地卡（未添加）：菜单里不应有任何移除项。
  await cardOf("pure-local").locator("summary").click();
  await assertMenuHasNoRemove(cardOf("pure-local"));
  // 点中性区域收起菜单（点 summary/details 不触发 document 关闭监听）。
  await page.locator("h3").first().click();

  // 合并卡：文案「移除添加的仓库」，点击后回调携带合并卡 key。
  await cardOf("alpha").locator("summary").click();
  await cardOf("alpha").getByRole("button", { name: "移除添加的仓库" }).click();
  assert.deepEqual(
    JSON.parse(await page.textContent('[data-testid="removed-log"]')),
    ["local:D:/ws/alpha"],
    "点合并卡移除应回调合并卡自身",
  );

  // 远程卡：文案「移除仓库」。
  await cardOf("beta").locator("summary").click();
  await cardOf("beta").getByRole("button", { name: "移除仓库" }).click();
  assert.deepEqual(
    JSON.parse(await page.textContent('[data-testid="removed-log"]')),
    ["local:D:/ws/alpha", "remote:beta"],
    "点远程卡移除应回调远程卡自身",
  );
  await screenshot("b-remove-gating.png");
});

async function assertMenuHasNoRemove(card) {
  for (const label of ["移除仓库", "移除添加的仓库"]) {
    const count = await card.getByRole("button", { name: label }).count();
    assert.equal(count, 0, `纯本地卡不应出现「${label}」菜单项`);
  }
}

test("C. 从项目导入：去重展示、禁勾标记、全选与确认链路", async () => {
  // 弹窗默认关着（覆盖层会挡住页面），先打开。
  await page.getByTestId("toggle-import").click();
  await page.getByText("从项目导入仓库").waitFor({ state: "visible" });
  // 标记：已在列表 / 同名仓库 / 无法识别地址（「已在列表」是同名徽章的子串，须精确匹配）。
  await page.getByText("已在列表", { exact: true }).waitFor({ state: "visible" });
  await page.getByText("同名仓库已在列表（本地登记的是迁移前老地址，建议先更新克隆地址）").waitFor({
    state: "visible",
  });
  await page.getByText("无法识别远程地址").waitFor({ state: "visible" });
  // 多克隆合并一行（两条路径 + 计数说明）。
  assert.ok(
    (await page.getByText("（2 处克隆）").count()) === 1,
    "同仓库多克隆应合并为一行并标注数量",
  );
  // 已在列表 / 同名同实例 / 无身份的行都不可勾选。
  const gammaRow = page.locator("label", { hasText: "gamma" });
  assert.equal(await gammaRow.locator("input[type=checkbox]").isDisabled(), true, "已添加行应禁勾");
  const epsilonRow = page.locator("label", { hasText: "D:/old/alpha" });
  assert.equal(
    await epsilonRow.locator("input[type=checkbox]").isDisabled(),
    true,
    "同名同实例行（老地址场景）应禁勾",
  );
  const deltaRow = page.locator("label", { hasText: "delta" });
  assert.equal(
    await deltaRow.locator("input[type=checkbox]").isDisabled(),
    true,
    "无身份行应禁勾",
  );

  // 全选只作用于可导入行（alpha + beta，不含 gamma/epsilon/delta）。
  await page.getByRole("checkbox", { name: "全选可导入仓库" }).click();
  assert.deepEqual(JSON.parse(await page.textContent('[data-testid="import-confirmed"]')), null);
  const confirmButton = page.getByTestId("import-confirm");
  assert.match(await confirmButton.textContent(), /导入 2 个仓库/, "全选后应计数 2");

  // 取消全选后只勾 alpha（按克隆路径定位，同名行不含此路径）→ 确认 → 载荷只含 alpha。
  await page.getByRole("checkbox", { name: "全选可导入仓库" }).click();
  const alphaRow = page.locator("label", { hasText: "D:/ws/alpha" });
  await alphaRow.locator("input[type=checkbox]").click();
  assert.match(await confirmButton.textContent(), /导入 1 个仓库/, "单选后应计数 1");
  await confirmButton.click();
  assert.deepEqual(
    JSON.parse(await page.textContent('[data-testid="import-confirmed"]')),
    ["k-alpha"],
    "确认应只携带勾选的可导入行",
  );
  await screenshot("c-import-dialog.png");
});
