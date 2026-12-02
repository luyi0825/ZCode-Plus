import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { chromium } from "playwright-core";

const root = fileURLToPath(new URL("../../../../../../", import.meta.url));
const entry = "/packages/ui/test/browser/manual-review/pending/workflow-digest-phases.fixture.tsx";
const artifacts = join(root, "packages/desktop/.e2e-artifacts/workflow-digest-phases-browser");
let server;
let browser;
let origin;

before(async () => {
  await mkdir(artifacts, { recursive: true });
  server = await createServer({
    root,
    configFile: false,
    plugins: [
      {
        name: "workflow-digest-phases-fixture",
        configureServer(vite) {
          vite.middlewares.use(async (req, res, next) => {
            if (!req.url?.startsWith("/fixture?")) return next();
            res.setHeader("Content-Type", "text/html");
            res.end(
              await vite.transformIndexHtml(
                req.url,
                `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"/></head><body><div id="root"></div><script type="module" src="${entry}"></script></body></html>`,
              ),
            );
          });
        },
      },
      react(),
      tailwindcss(),
    ],
    resolve: { alias: { "@": `${root}packages/ui/src` } },
    optimizeDeps: { entries: [entry.slice(1)] },
    server: {
      host: "127.0.0.1",
      port: 0,
      hmr: false,
      watch: { ignored: ["**/packages/desktop/out/**", "**/.e2e-artifacts/**"] },
    },
  });
  await server.listen();
  origin = server.resolvedUrls.local[0];
  browser = await chromium.launch(
    process.env.CHROME_EXECUTABLE_PATH
      ? { executablePath: process.env.CHROME_EXECUTABLE_PATH }
      : { channel: "chrome" },
  );
});

after(async () => {
  await browser?.close();
  await server?.close();
});

const scenarios = [
  { name: "DIGEST-PHASES-01 desktop", width: 1200, height: 900, theme: "dark", locale: "zh-CN" },
  // 窄屏把三张卡都收进一张整页图：手机宽度下列表会换行，卡片比桌面高得多。
  { name: "DIGEST-PHASES-02 narrow", width: 390, height: 1500, theme: "light", locale: "en-US" },
];

for (const scenario of scenarios) {
  test(scenario.name, async () => {
    const page = await browser.newPage({
      viewport: { width: scenario.width, height: scenario.height },
    });
    page.setDefaultTimeout(60_000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    try {
      await page.goto(`${origin}fixture?theme=${scenario.theme}&locale=${scenario.locale}`);
      const small = page.getByTestId("workflow-run-digest-acceptance-small");
      await small.waitFor();

      // 5 站：全量渲染，前三站并行，不出现折叠行。
      const smallStations = small.locator('[data-testid="workflow-timeline-station"]');
      assert.equal(await smallStations.count(), 5);
      assert.equal(await small.locator('[data-testid="workflow-digest-parallel"]').count(), 1);
      assert.equal(await small.locator('[data-testid="workflow-digest-gap"]').count(), 0);
      await smallStations.first().locator('[data-testid="workflow-timeline-station-head"]').click();
      assert.equal(await page.locator("body").getAttribute("data-opened-phase"), "phase#0");

      // 12 站：窗口化只保留 8/9/10/11，前 8 站折成一行；9 站 4 枚药丸显示 3 + 1 门。
      const long = page.getByTestId("workflow-run-digest-acceptance-long");
      const longStations = long.locator('[data-testid="workflow-timeline-station"]');
      const viewed = page.viewportSize();
      assert.equal(await longStations.count(), 4);
      const gap = long.locator('[data-testid="workflow-digest-gap"]');
      assert.equal(await gap.count(), 1);
      assert.equal(await gap.getAttribute("data-gap-count"), "8");
      assert.equal(await gap.getAttribute("data-gap-placement"), "earlier");
      assert.equal(await long.locator('[data-testid="workflow-digest-parallel"]').count(), 1);
      assert.equal(await long.locator('[data-testid="workflow-digest-pills-more"]').count(), 1);
      assert.equal(await long.locator('[data-testid="workflow-agent-pill"]').count(), 6);
      await gap.click();
      assert.equal(await page.locator("body").getAttribute("data-opened-phase"), "phase#0");
      await long.locator('[data-testid="workflow-digest-pills-more"]').click();
      assert.equal(await page.locator("body").getAttribute("data-opened-phase"), "phase#9");

      // 同名执行者不再复述阶段名：三枚药丸只画 模型 · 耗时，名字留在 tooltip 里。
      const same = page.getByTestId("workflow-run-digest-acceptance-same-name");
      await same.waitFor();
      assert.match(await same.getByTestId("workflow-card-detail").innerText(), /42\.1k tokens/);
      const samePills = same.locator('[data-testid="workflow-agent-pill"]');
      assert.equal(await samePills.count(), 3);
      assert.equal(await samePills.locator(".wf-pill-name").count(), 0);
      const firstMeta = samePills.nth(0).locator('[data-testid="workflow-pill-meta"]');
      const runningMeta = samePills.nth(1).locator('[data-testid="workflow-pill-meta"]');
      assert.equal(await firstMeta.getAttribute("data-pill-model"), "deepseek-v4.1-flash");
      assert.equal(await firstMeta.getAttribute("data-pill-duration-ms"), "12000");
      const runningMs = Number(await runningMeta.getAttribute("data-pill-duration-ms"));
      assert.ok(runningMs >= 5000 && runningMs < 60000);
      assert.match(await runningMeta.innerText(), /·/);
      // 第三站没派发：有模型（会话模型）但没有耗时，绝不写 0s。
      assert.equal(
        await samePills.nth(2).locator('[data-testid="workflow-pill-duration"]').count(),
        0,
      );
      assert.match((await samePills.nth(0).getAttribute("title")) ?? "", /步骤一/);
      assert.match((await samePills.nth(1).getAttribute("title")) ?? "", /说测试/);

      // 收起：空白处切换只留表头；再点回来恢复阶段行。
      await small.click({ position: { x: 5, y: 5 } });
      assert.equal(await small.locator('[data-testid="workflow-digest-phases"]').count(), 0);
      await small.click({ position: { x: 5, y: 5 } });
      assert.equal(await small.locator('[data-testid="workflow-digest-phases"]').count(), 1);

      // 纵向布局不产生横向滚动；卡片在视口内。
      const longBox = await long.boundingBox();
      assert.ok(longBox && longBox.x >= 0 && longBox.x + longBox.width <= viewed.width);
      const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
      assert.ok(scrollWidth <= viewed.width + 1);

      await page.screenshot({
        path: join(artifacts, `${scenario.width}-${scenario.theme}-${scenario.locale}.png`),
        fullPage: true,
      });
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });
}
