// 手动压缩入口：context 面板里的要求输入框与压缩按钮，以及 /compact <要求> 的解析。
import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { chromium } from "playwright-core";

const root = fileURLToPath(new URL("../../../../../../", import.meta.url));
const entry =
  "/packages/ui/test/browser/manual-review/pending/chat-input-context-compact-entry.fixture.tsx";
const artifacts = join(root, "packages/desktop/.e2e-artifacts/chat-input-context-compact-entry");
let server, browser, origin;
before(async () => {
  await mkdir(artifacts, { recursive: true });
  server = await createServer({
    root,
    configFile: false,
    plugins: [
      {
        name: "compact-entry-fixture",
        enforce: "pre",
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

async function sentCommands(page) {
  return JSON.parse((await page.getByTestId("compact-entry-sent").textContent()) ?? "[]");
}

test("压缩入口：只点击发送 /compact，回车附上要求，输入期间鼠标移开不关闭", async () => {
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  try {
    await page.goto(`${origin}fixture?theme=light&locale=zh-CN`, { timeout: 60_000 });
    const trigger = page.getByTestId("chat-context-usage-trigger");
    const input = page.getByTestId("chat-context-compact-request-input");
    const button = page.getByTestId("chat-context-compact-button");
    await trigger.waitFor();
    assert.deepEqual(
      await JSON.parse((await page.getByTestId("compact-entry-parsed").textContent()) ?? "[]"),
      [
        { kind: "compact", displayText: "/compact" },
        {
          kind: "compact",
          displayText: "/compress 重点保留测试输出",
          instructions: "重点保留测试输出",
        },
      ],
    );
    assert.equal(await input.count(), 0, "面板未打开时不渲染压缩入口");

    await trigger.hover();
    await input.waitFor();
    assert.equal((await button.textContent())?.trim(), "压缩");
    await button.click();
    await input.waitFor({ state: "hidden" });
    assert.deepEqual(await sentCommands(page), ["/compact"], "只点击时不附带要求");

    await trigger.hover();
    await input.waitFor();
    await input.fill("  重点保留测试输出  ");
    await button.click();
    await input.waitFor({ state: "hidden" });
    assert.deepEqual(
      await sentCommands(page),
      ["/compact", "/compact 重点保留测试输出"],
      "点击时附上去掉首尾空白的要求",
    );

    await trigger.hover();
    await input.waitFor();
    await input.fill("重点保留报错原因");
    await page.keyboard.press("Enter");
    await input.waitFor({ state: "hidden" });
    assert.deepEqual(
      await sentCommands(page),
      ["/compact", "/compact 重点保留测试输出", "/compact 重点保留报错原因"],
      "回车时附上要求",
    );

    // 回车发送时指针仍停在触发器上，悬停卡片关闭后要移开再移回才会重新打开。
    await page.mouse.move(5, 5);
    await trigger.hover();
    await input.waitFor();
    await input.fill("重点保留文件路径");
    await page.mouse.move(5, 5);
    await page.waitForTimeout(300);
    assert.equal(await input.isVisible(), true, "输入框有内容时鼠标移开不关闭面板");
    await page.screenshot({ path: join(artifacts, "panel-zh-CN-light.png") });
    await input.fill("");
    await page.getByTestId("compact-entry-background").click();
    await input.waitFor({ state: "hidden" });

    // 回车发送后聚焦标记已复位：再次打开且未输入时，鼠标移开应正常关闭。
    await page.mouse.move(5, 5);
    await trigger.hover();
    await input.waitFor();
    await page.mouse.move(5, 5);
    await input.waitFor({ state: "hidden" });

    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test("压缩入口：禁用状态下按钮不可点", async () => {
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  try {
    await page.goto(`${origin}fixture?theme=dark&locale=en-US&disabled=1`, { timeout: 60_000 });
    await page.getByTestId("chat-context-usage-trigger").hover();
    const button = page.getByTestId("chat-context-compact-button");
    await button.waitFor();
    assert.equal(await button.isDisabled(), true);
    assert.deepEqual(await sentCommands(page), []);
    await page.screenshot({ path: join(artifacts, "panel-en-US-dark-disabled.png") });
  } finally {
    await page.close();
  }
});
