// IMPORT-01 验收夹具（2026-12-04）：三段现场。
// A. buildRepoGroups 纯函数直测——列表 = 我添加的清单（纯本地不立卡/合并/去重/远程兜底）。
// B. ReposSidebar——合并卡「移除添加的仓库」、远程卡「移除仓库」、纯本地卡无移除项。
// C. ImportReposDialog——去重展示（多克隆合一行）、已在列表/无法识别地址禁勾、全选与确认。
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { ReposSidebar } from "@/review-center/ReposSidebar.js";
import { ImportReposDialog } from "@/review-center/ImportReposDialog.js";
import { buildRepoGroups } from "@/review-center/reviewCenterModel.js";
import type { RepoImportCandidate } from "@/review-center/useRepoImport.js";
import type { ReviewRepoGroup } from "@/review-center/useReviewCenter.js";
import type { ReviewRecord } from "@/review-center/contract.js";
import type { GitRepositorySummary, PullRequestRepoIdentity } from "@zcode/shared";
import "@/styles.css";

document.documentElement.className = "theme-zai-light";

const identityAlpha: PullRequestRepoIdentity = {
  host: "gitlab",
  hostname: "git.n.xiaomi.com",
  owner: "mit",
  repo: "alpha",
};
const identityBeta: PullRequestRepoIdentity = {
  host: "gitlab",
  hostname: "git.n.xiaomi.com",
  owner: "mit",
  repo: "beta",
};
const identityGamma: PullRequestRepoIdentity = {
  host: "gitlab",
  hostname: "git.n.xiaomi.com",
  owner: "mit",
  repo: "gamma",
};
// 同名同实例不同 owner：模拟「本地登记老地址（迁移前 group）」场景。
const identityEpsilon: PullRequestRepoIdentity = {
  host: "gitlab",
  hostname: "git.n.xiaomi.com",
  owner: "mit-archive",
  repo: "alpha",
};
const identityPure: PullRequestRepoIdentity = {
  host: "gitlab",
  hostname: "git.n.xiaomi.com",
  owner: "mit",
  repo: "pure-local",
};

function summaryOf(repoRoot: string): GitRepositorySummary {
  // 夹具只关心 buildRepoGroups 消费的 repoRoot / isDirty 两个字段，其余省略。
  return { repoRoot, isDirty: false } as unknown as GitRepositorySummary;
}

const records: ReviewRecord[] = [];

// —— A：列表组装规则（纯函数直测）——
const built = buildRepoGroups({
  probed: [
    { summary: summaryOf("D:/ws/pure"), identity: identityPure }, // 未添加 → 不立卡
    { summary: summaryOf("D:/ws/alpha"), identity: identityAlpha }, // 已添加 + 本地克隆 → 合并卡
    { summary: summaryOf("D:/backup/alpha"), identity: identityAlpha }, // 同身份第二克隆 → 去重丢弃
    { summary: summaryOf("D:/ws/noid"), identity: null }, // 无身份 → 不立卡
    null, // 探测失败 → 忽略
  ],
  registered: [
    { identity: identityAlpha, addedAt: 1 },
    { identity: identityBeta, addedAt: 2 },
  ],
  previousGroups: [],
});

// —— B：侧栏（移除入口门控）——
const sidebarGroups: ReviewRepoGroup[] = [
  {
    key: "local:D:/ws/pure",
    kind: "local",
    name: "pure-local",
    path: "D:/ws/pure",
    repoRoot: "D:/ws/pure",
    workspacePath: "D:/ws/pure",
    identity: identityPure,
    isDirty: false,
    prs: [],
  },
  {
    key: "local:D:/ws/alpha",
    kind: "local",
    name: "alpha",
    path: "D:/ws/alpha",
    repoRoot: "D:/ws/alpha",
    workspacePath: "D:/ws/alpha",
    identity: identityAlpha,
    remotePath: "git.n.xiaomi.com/mit/alpha",
    isDirty: false,
    prs: [],
  },
  {
    key: "remote:beta",
    kind: "remote",
    name: "beta",
    path: "git.n.xiaomi.com/mit/beta",
    identity: identityBeta,
    prs: [],
  },
];

function SidebarHarness() {
  const [removed, setRemoved] = useState<string[]>([]);
  return (
    <section style={{ width: 320, padding: 8 }}>
      <h3>B. 仓库侧栏（移除门控）</h3>
      <ReposSidebar
        repoGroups={sidebarGroups}
        records={records}
        starredRepos={{}}
        repoGroupStore={{ groups: [], assignment: {} }}
        repoQuery=""
        repoStarOnly={false}
        collapsedRepoGroups={{}}
        selectedRepoKey={null}
        runningCountForGroup={() => 0}
        onRepoQuery={() => undefined}
        onRepoStarOnly={() => undefined}
        onToggleCollapsedGroup={() => undefined}
        onSelectRepo={() => undefined}
        onToggleStarRepo={() => undefined}
        onSetRepoGroup={() => undefined}
        onNewGroup={() => undefined}
        onNewGroupFor={() => undefined}
        onAddRepo={() => undefined}
        onImportRepos={() => undefined}
        onEditConfig={() => undefined}
        onRemoveRepo={(group) => setRemoved((current) => [...current, group.key])}
        onOpenExternalRecord={() => undefined}
      />
      <div data-testid="removed-log">{JSON.stringify(removed)}</div>
    </section>
  );
}

// —— C：从项目导入弹窗（去重展示 + 勾选确认）——
const importCandidates: RepoImportCandidate[] = [
  // 同一仓库两处克隆：hook 层已合并为一行（两条 paths）。
  { key: "k-alpha", name: "alpha", paths: ["D:/ws/alpha", "D:/backup/alpha"], identity: identityAlpha },
  { key: "k-beta", name: "beta", paths: ["D:/ws/beta"], identity: identityBeta },
  { key: "k-gamma", name: "gamma", paths: ["D:/ws/gamma"], identity: identityGamma },
  { key: "k-epsilon", name: "alpha", paths: ["D:/old/alpha"], identity: identityEpsilon },
  { key: "no-identity:D:/ws/delta", name: "delta", paths: ["D:/ws/delta"], identity: null },
];

function ImportHarness() {
  const [visible, setVisible] = useState(false);
  const [checkedKeys, setCheckedKeys] = useState<ReadonlySet<string>>(new Set());
  const [confirmed, setConfirmed] = useState<string[] | null>(null);
  const addedKeys = new Set(["k-gamma"]); // gamma 已在注册表（地址完全一致）
  const sameNameKeys = new Set(["k-epsilon"]); // epsilon 同名同实例（老地址场景）
  // 与 useRepoImport.selectableKeys 同口径：排除已添加 + 同名同实例。
  const selectable = importCandidates
    .filter((row) => row.identity !== null && !addedKeys.has(row.key) && !sameNameKeys.has(row.key))
    .map((row) => row.key);
  const allSelected = selectable.length > 0 && selectable.every((key) => checkedKeys.has(key));
  return (
    <section style={{ padding: 8 }}>
      <h3>C. 从项目导入</h3>
      {/* 弹窗是 fixed 全屏覆盖层，默认关着以免挡住 B 段侧栏交互；用例先点开关再操作弹窗。 */}
      <button type="button" data-testid="toggle-import" onClick={() => setVisible(true)}>
        打开导入弹窗
      </button>
      {visible ? (
        <ImportReposDialog
        projects={[
          { name: "workspace", roots: ["D:/ws"] },
          { name: "backup", roots: ["D:/backup"] },
        ]}
        selectedProject="workspace"
        scanning={false}
        scanError={null}
        candidates={importCandidates}
        addedKeys={addedKeys}
        sameNameKeys={sameNameKeys}
        checkedKeys={checkedKeys}
        allSelected={allSelected}
        importing={false}
        unavailable={false}
        onSelectProject={() => undefined}
        onToggle={(key) =>
          setCheckedKeys((current) => {
            const next = new Set(current);
            if (next.has(key)) {
              next.delete(key);
            } else {
              next.add(key);
            }
            return next;
          })
        }
        onToggleAll={() =>
          setCheckedKeys(allSelected ? new Set() : new Set<string>(selectable))
        }
        onConfirm={() => setConfirmed([...checkedKeys])}
        onClose={() => setVisible(false)}
        />
      ) : null}
      <div data-testid="import-confirmed">{JSON.stringify(confirmed)}</div>
    </section>
  );
}

function Main() {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24, padding: 16 }}>
      <section style={{ padding: 8 }}>
        <h3>A. 列表组装规则</h3>
        <div data-testid="build-keys">{JSON.stringify(built.map((group) => group.key))}</div>
        <div data-testid="build-merged">
          {JSON.stringify(built.map((group) => group.remotePath ?? null))}
        </div>
        <div data-testid="build-names">{JSON.stringify(built.map((group) => group.name))}</div>
      </section>
      <SidebarHarness />
      <ImportHarness />
    </div>
  );
}

const container = document.getElementById("root");
if (container) {
  createRoot(container).render(
    <ZCodeIntlProvider>
      <Main />
    </ZCodeIntlProvider>,
  );
}
