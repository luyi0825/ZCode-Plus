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
const entry = "/packages/ui/test/browser/manual-review/pending/workflow-plus-progress.fixture.tsx";
const artifacts = join(root, "packages/desktop/.e2e-artifacts/workflow-plus-progress-browser");
const mocks = new Map([
  [
    "@/settings/saved-workflows/useSavedWorkflowLauncher.js",
    `
    export function useSavedWorkflowLauncher() {
      return {
        launch: async (target, request) => {
          window.__workflowFixture.recordLaunch(target, request);
          return { ok: true, sessionId: "session-1", runId: "run-project-1", toolCallId: "launch-1" };
        },
        pending: false,
        error: null,
        clearError: () => {},
      };
    }
    `,
  ],
]);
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
        name: "workflow-plus-progress-fixture",
        enforce: "pre",
        resolveId(id) {
          const source = id.replace(`${root}packages/ui/src/`, "@/");
          if (mocks.has(source)) return `\0fixture:${source}`;
        },
        load(id) {
          if (id.startsWith("\0fixture:")) return mocks.get(id.slice(9));
        },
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
    optimizeDeps: { entries: [entry.slice(1)], exclude: [...mocks.keys()] },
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
  { name: "WORKFLOW-PLUS-01 desktop progress", width: 1200, theme: "dark", locale: "zh-CN" },
  { name: "WORKFLOW-PLUS-02 narrow progress", width: 390, theme: "light", locale: "en-US" },
];

for (const scenario of scenarios) {
  test(scenario.name, async () => {
    const page = await browser.newPage({ viewport: { width: scenario.width, height: 844 } });
    page.setDefaultTimeout(60_000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    try {
      await page.goto(`${origin}fixture?theme=${scenario.theme}&locale=${scenario.locale}`);
      // 卡片默认不内联步骤流程；「预览」按钮按需在弹窗里展开。
      const previewButton = page.getByTestId("workflow-plus-card-preview-project-flow");
      await previewButton.waitFor();
      const previewBox = await previewButton.boundingBox();
      assert.ok(
        previewBox && previewBox.x >= 0 && previewBox.x + previewBox.width <= scenario.width,
      );
      assert.equal(await page.getByTestId("workflow-plus-card-steps").count(), 0);
      await previewButton.click();
      const previewDialog = page.getByTestId("workflow-plus-card-preview-dialog");
      await previewDialog.waitFor();
      assert.equal(await previewDialog.getByTestId("workflow-plus-card-steps").count(), 1);
      assert.match(await previewDialog.innerText(), /调用链路CR/u);
      assert.match(await previewDialog.innerText(), /代码规范CR/u);
      await page.screenshot({
        path: join(artifacts, `${scenario.width}-${scenario.theme}-${scenario.locale}-preview.png`),
        fullPage: true,
      });
      await page.keyboard.press("Escape");
      await previewDialog.waitFor({ state: "detached" });

      const progress = page.getByTestId("workflow-plus-card-progress-project-flow");
      await progress.waitFor();
      assert.match(await progress.innerText(), /1\/2/u);
      assert.match(await progress.innerText(), /修复/u);

      await progress.click();
      assert.equal(await page.getAttribute("body", "data-open-run"), "run-project-1");
      await page.waitForFunction(() => window.__workflowFixture.runListCalls() >= 2);

      await page.getByTestId("workflow-plus-card-run-project-flow").click();
      const launch = await page.evaluate(() => window.__workflowFixture.lastLaunch());
      assert.equal(launch?.target.projectId, "project-1");
      assert.equal(launch?.target.hostId, "local");
      assert.equal(launch?.target.workspacePath, "/workspace");
      assert.equal(launch?.request.scope, "project");

      await page.evaluate(() => window.__workflowFixture.settle());
      await progress.waitFor({ state: "detached" });
      const settledCalls = await page.evaluate(() => window.__workflowFixture.runListCalls());
      await page.waitForTimeout(1_200);
      assert.equal(
        await page.evaluate(() => window.__workflowFixture.runListCalls()),
        settledCalls,
      );

      await page.getByTestId("workflow-plus-card-run-global-flow").click();
      await page.getByTestId("workflow-launch-dialog").waitFor();
      await page.getByTestId("workflow-launch-target").waitFor();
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
