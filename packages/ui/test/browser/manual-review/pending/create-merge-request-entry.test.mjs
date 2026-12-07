// 创建 MR 入口（docs/git/create-merge-request.md）：干净态胶囊显示、浮层「创建 MR」行、创建弹窗。
//
// 场景：工作区干净（无未提交改动）+ 当前分支已推送（有 upstream）——这正是要建 MR 的时刻，
// 改动前胶囊此时根本不显示。夹具不注入 pluginManagementService，CR 插件门控不通过，
// 因此浮层里只有「创建 MR」行、没有「发起代码评审」行（与本次验证无关）。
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
const entry = join(root, "create-mr-fixture.tsx").replaceAll("\\", "/");
const artifacts = join(root, "packages/desktop/.e2e-artifacts/create-mr-entry-browser");

const fixture = `
import { createRoot } from "react-dom/client";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { ServiceProvider } from "@/hooks/useServices.js";
import { ComposerStatusRow, ConversationStatusPanel } from "@/v4/ConversationStatusPanel.js";
import { GitStatusRepositoryContext } from "@/hooks/useGitRepository.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import "@/styles.css";

const services = {
  gitService: {
    listBranchTargets: async () => ({
      defaultBranch: "origin/main",
      upstreamBranch: "origin/feat/acp-agent",
      currentBranch: "feat/acp-agent",
      remoteBranches: ["origin/main", "origin/develop", "origin/feat/acp-agent"],
      localBranches: ["main"],
    }),
    refresh: async () => ({ summary: null }),
  },
  pullRequestService: {
    getProviderState: async () => ({ host: "gitlab", available: true }),
    getCurrentPullRequest: async () => null,
    createPullRequest: async () => ({
      ref: { host: "gitlab", owner: "o", repo: "r", number: 42, headSha: "abc", baseBranch: "main", headBranch: "feat/acp-agent" },
      title: "t", state: "open", author: "a", isDraft: false, updatedAt: 0, additions: 0, deletions: 0, changedFiles: 0,
    }),
  },
  reviewScopeService: {
    resolve: async () => ({ target: null, repos: [] }),
    preview: async () => ({ repoCount: 0, withChanges: 0, skippedCount: 0 }),
  },
  projectService: { readProjects: async () => [] },
};

function Fixture() {
  return (
    <ZCodeIntlProvider initialLocale="zh-CN">
      <ServiceProvider services={services}>
        <TooltipProvider>
          <main className="h-screen bg-background text-foreground p-3">
            <div className="fixed bottom-4 left-4 right-4">
              <GitStatusRepositoryContext.Provider
                value={{
                  workspacePath: "/example",
                  openChange: () => {},
                  state: { datasets: { unstaged: { sections: [] }, staged: { sections: [] } } },
                }}
              >
                <ComposerStatusRow>
                  <ConversationStatusPanel
                    workspacePath="/example"
                    parentSessionId="parent"
                    gitSummary={{
                      isRepository: true,
                      branchName: "feat/acp-agent",
                      headRefType: "branch",
                      trackingBranchName: "origin/feat/acp-agent",
                      isDirty: false,
                    }}
                    gitWorktreeChangeSummary={{ added: 0, removed: 0 }}
                    onRefreshGit={() => {}}
                    onOpenGitReview={() => {}}
                  />
                </ComposerStatusRow>
              </GitStatusRepositoryContext.Provider>
            </div>
          </main>
        </TooltipProvider>
      </ServiceProvider>
    </ZCodeIntlProvider>
  );
}
createRoot(document.getElementById("root")).render(<Fixture />);
`;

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
        name: "create-mr-fixture",
        resolveId(id) {
          if (id === "/create-mr-fixture.tsx") return entry;
        },
        load(id) {
          if (id === entry || id.replaceAll("\\", "/") === entry) return fixture;
        },
        configureServer(vite) {
          vite.middlewares.use(async (req, res, next) => {
            if (!req.url?.startsWith("/fixture?")) return next();
            res.setHeader("Content-Type", "text/html");
            res.end(
              await vite.transformIndexHtml(
                req.url,
                '<html><head><meta name="viewport" content="width=device-width, initial-scale=1" /></head><body><div id="root"></div><script type="module" src="/create-mr-fixture.tsx"></script></body></html>',
              ),
            );
          });
        },
      },
      react(),
      tailwindcss(),
    ],
    resolve: {
      alias: {
        "@": join(root, "packages/ui/src"),
        "@zcode/shared/zcode-protocol-v4": join(
          root,
          "packages/shared/src/zcode-protocol-v4/index.ts",
        ),
      },
    },
    optimizeDeps: {
      entries: [],
      include: [
        "react",
        "react-dom/client",
        "react/jsx-runtime",
        "class-variance-authority",
        "clsx",
        "lucide-react",
        "radix-ui",
        "tailwind-merge",
        "zod",
        "zustand",
      ],
    },
    server: { host: "127.0.0.1", port: 0, hmr: false },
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

test("干净态胶囊显示分支名与可建 MR，浮层有创建 MR 行，弹窗可打开并带目标分支候选", async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    await page.goto(`${origin}fixture?theme=light&locale=zh-CN`);
    // 干净态：有 upstream 时胶囊必须出现（改动前只有未提交改动才出现）。
    await page.waitForSelector("text=feat/acp-agent", { timeout: 15000 });
    await page.screenshot({ path: join(artifacts, "01-capsule-clean.png") });

    await page.click("text=feat/acp-agent");
    await page.waitForSelector("text=创建 MR", { timeout: 10000 });
    await page.screenshot({ path: join(artifacts, "02-popover-entry.png") });

    await page.click("text=创建 MR");
    await page.waitForSelector("text=目标分支", { timeout: 10000 });
    // 平台探测是异步的（getProviderState + getCurrentPullRequest），等它落到可创建态。
    await page.waitForSelector("text=源分支", { timeout: 10000 });
    await page.screenshot({ path: join(artifacts, "03-create-dialog.png") });

    const body = await page.textContent("body");
    assert.ok(body.includes("feat/acp-agent"), "弹窗应显示当前分支作为源分支");
    assert.ok(body.includes("origin/main"), "目标分支候选应包含仓库默认分支");
  } finally {
    await page.close();
  }
});
