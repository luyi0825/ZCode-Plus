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
const entry = "/packages/ui/test/browser/manual-review/pending/workflow-plus-editor.fixture.tsx";
const artifacts = join(root, "packages/desktop/.e2e-artifacts/workflow-plus-editor-browser");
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
        name: "workflow-plus-editor-fixture",
        enforce: "pre",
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

test("WORKFLOW-EDITOR-01 desktop configuration and save", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(60_000);
  const errors = [];
  page.on("pageerror", (error) => {
    errors.push(String(error));
    console.error(error);
  });
  page.on("console", (message) => {
    if (message.type() === "error") console.error(message.text());
  });
  try {
    await page.goto(`${origin}fixture?theme=dark&locale=zh-CN`);
    await page.waitForFunction(
      () => document.querySelector('[data-testid="workflow-editor-name"]')?.value === "review-flow",
    );
    await page.getByTestId("workflow-editor-description").fill("审查与修复");

    const firstBackend = page
      .locator(
        '[data-testid^="workflow-editor-step-acp-"]:not([data-testid^="workflow-editor-step-acp-model-"])',
      )
      .first();
    await firstBackend.click();
    const firstOption = page.locator('[role="option"]').first();
    await firstOption.waitFor();
    assert.match(await firstOption.innerText(), /跟主 Agent 一致/u);
    await page.keyboard.press("Escape");
    const nativeThought = page.locator('[data-testid^="workflow-editor-step-thought-"]').first();
    await nativeThought.waitFor();
    await nativeThought.click();
    await page.getByRole("option", { name: /high/i }).click();

    await firstBackend.click();
    await page.getByRole("option", { name: "Codex CLI", exact: true }).click();
    const acpModel = page.locator('[data-testid^="workflow-editor-step-acp-model-"]').first();
    await acpModel.waitFor();
    await acpModel.click();
    await page.getByRole("option", { name: "GPT-5.2", exact: true }).click();
    const acpThought = page.locator('[data-testid^="workflow-editor-step-thought-"]').first();
    await acpThought.click();
    await page.getByRole("option", { name: "High", exact: true }).click();

    const firstPrompt = page.locator('[data-testid^="workflow-editor-step-prompt-"]').first();
    await firstPrompt.fill("审查当前改动");
    const firstSkills = page.locator('[data-testid^="workflow-editor-step-skills-"]').first();
    await firstSkills.click();
    await page.getByRole("checkbox", { name: /open-code-review/u }).click();
    await page.keyboard.press("Escape");

    await page.getByTestId("workflow-editor-add-step").click();
    const stepNavs = page.locator('[data-testid^="workflow-editor-step-nav-"]');
    assert.equal(await stepNavs.count(), 2);
    await stepNavs.first().click();
    await stepNavs.nth(1).click();
    const secondExecution = page
      .locator('[data-testid^="workflow-editor-step-execution-"]')
      .first();
    await secondExecution.click();
    await page.getByRole("option", { name: "默认会话", exact: true }).click();
    await page.locator('[data-testid^="workflow-editor-step-prompt-"]').first().fill("修复问题");
    await page.locator('[data-testid^="workflow-editor-step-parallel-"]').first().click();

    await page.screenshot({
      path: join(artifacts, "desktop-configured.png"),
      fullPage: true,
    });
    await page.getByTestId("workflow-editor-save").click();
    await page.waitForFunction(() => document.body.dataset.saved === "true");
    const saved = await page.evaluate(() => window.__workflowEditorFixture.lastSaved());
    assert.equal(saved?.name, "review-flow");
    const steps = saved?.definition?.steps;
    assert.equal(steps?.[0]?.backend, "acp");
    assert.equal(steps?.[0]?.acp?.backendId, "codex");
    assert.equal(steps?.[0]?.acp?.modelId, "gpt-5.2");
    assert.equal(steps?.[0]?.acp?.thoughtLevel, "high");
    assert.deepEqual(steps?.[0]?.skills, ["open-code-review"]);
    assert.equal(steps?.[1]?.execution, "session");
    assert.equal(steps?.[1]?.parallelWithPrevious, true);
    assert.equal(steps?.[1]?.backend, undefined);
    assert.equal(steps?.[1]?.model, undefined);
    assert.equal(steps?.[1]?.acp, undefined);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test("WORKFLOW-EDITOR-02 narrow layout has no horizontal overflow", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(60_000);
  const errors = [];
  page.on("pageerror", (error) => {
    errors.push(String(error));
    console.error(error);
  });
  page.on("console", (message) => {
    if (message.type() === "error") console.error(message.text());
  });
  try {
    await page.goto(`${origin}fixture?theme=light&locale=en-US`);
    await page.getByTestId("workflow-editor").waitFor();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    assert.ok(overflow <= 1, `horizontal overflow: ${overflow}`);
    await page.screenshot({
      path: join(artifacts, "mobile-layout.png"),
      fullPage: true,
    });
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});
