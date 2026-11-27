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
const entry = "/packages/ui/test/browser/manual-review/pending/acp-agent-version.fixture.tsx";
const artifacts = join(root, "packages/desktop/.e2e-artifacts/acp-agent-version-browser");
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
        name: "acp-agent-version-fixture",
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
  {
    name: "ACP01 desktop registry and local version states",
    width: 1200,
    theme: "dark",
    locale: "zh-CN",
    labels: {
      install: "安装",
      upgrade: "升级",
    },
  },
  {
    name: "ACP02 narrow English registry and local version states",
    width: 390,
    theme: "light",
    locale: "en-US",
    labels: {
      install: "Install",
      upgrade: "Upgrade",
    },
  },
];

for (const scenario of scenarios) {
  test(scenario.name, async () => {
    const page = await browser.newPage({ viewport: { width: scenario.width, height: 844 } });
    page.setDefaultTimeout(60_000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    try {
      await page.goto(`${origin}fixture?theme=${scenario.theme}&locale=${scenario.locale}`);
      const row = (id) => page.locator(`[data-testid="acp-agent-row"][data-agent-id="${id}"]`);
      const claude = row("claude-code");
      const gemini = row("gemini");
      const opencode = row("opencode");
      const kimi = row("kimi");
      const codex = row("codex");
      const pi = row("pi");
      await claude.getByTestId("acp-agent-version").waitFor();
      assert.equal(await page.getByTestId("acp-agent-row").count(), 6);

      assert.equal(await claude.getByTestId("acp-agent-version").innerText(), "0.110.0");
      assert.equal(await claude.getByTestId("acp-agent-registry-version").count(), 0);
      assert.equal(await claude.getByTestId("acp-agent-upgrade").count(), 0);

      assert.equal(await gemini.getByTestId("acp-agent-version").innerText(), "0.71.1");
      assert.equal(await gemini.getByTestId("acp-agent-registry-version").count(), 0);
      assert.equal(
        await gemini.getByTestId("acp-agent-upgrade").innerText(),
        scenario.labels.install,
      );

      assert.equal(await opencode.getByTestId("acp-agent-version").innerText(), "2.4.2");
      assert.equal(await opencode.getByTestId("acp-agent-registry-version").count(), 0);
      assert.equal(await opencode.getByTestId("acp-agent-upgrade").count(), 0);

      assert.equal(await kimi.getByTestId("acp-agent-version").innerText(), "2.2.0");
      assert.match(await kimi.getByTestId("acp-agent-registry-version").innerText(), /2\.8\.0/);
      assert.equal(
        await kimi.getByTestId("acp-agent-upgrade").innerText(),
        scenario.labels.upgrade,
      );

      assert.match(await codex.innerText(), /Codex CLI/);
      assert.equal(await codex.getByTestId("acp-agent-version").innerText(), "2.11.0");
      assert.match(await codex.getByTestId("acp-agent-registry-version").innerText(), /2\.12\.1/);
      assert.equal(
        await codex.getByTestId("acp-agent-upgrade").innerText(),
        scenario.labels.upgrade,
      );

      assert.match(await pi.innerText(), /Pi/);
      assert.equal(await pi.getByTestId("acp-agent-version").innerText(), "0.0.35");
      assert.equal(await pi.getByTestId("acp-agent-registry-version").count(), 0);
      assert.equal(await pi.getByTestId("acp-agent-upgrade").count(), 0);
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
