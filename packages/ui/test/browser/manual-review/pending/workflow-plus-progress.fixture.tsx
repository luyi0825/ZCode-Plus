import { createRoot } from "react-dom/client";
import type { IServiceAccessor } from "@zcode/services";
import type { ZCodeSavedWorkflowEntry, ZCodeSavedWorkflowRun } from "@zcode/shared";
import { WorkflowPlusGroup } from "@/settings/saved-workflows/WorkflowPlusGroup.js";
import { ServiceProvider } from "@/hooks/useServices.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { TabStoreProvider } from "@/store/TabStoreProvider.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import "@/styles.css";

const params = new URLSearchParams(location.search);
const locale = params.get("locale") === "en-US" ? "en-US" : "zh-CN";
localStorage.setItem("zcode-locale-preference", locale);
document.documentElement.className =
  params.get("theme") === "light" ? "theme-zai-light" : "theme-zai-dark dark";

const project = {
  projectId: "project-1",
  hostId: "local",
  workspacePath: "/workspace",
  label: "Workspace",
};
const projectEntry: ZCodeSavedWorkflowEntry = {
  name: "project-flow",
  description: "Two sequential tasks",
  scope: "project",
  path: "/workspace/.zcode/workflows/project-flow.workflow.yaml",
  kind: "declarative",
  steps: [
    {
      name: "调用链路CR",
      backend: "acp",
      acp: {
        backendId: "7315087d-3d5f-49c3-af9f-0dcfd8b11111",
        modelId: "zhipuai/glm-5.3-flash$max",
      },
    },
    { name: "代码规范CR", backend: "inherit", parallelWithPrevious: true },
    { name: "CR问题记录", execution: "session" },
  ],
};
const globalEntry: ZCodeSavedWorkflowEntry = {
  name: "global-flow",
  description: "Global workflow",
  scope: "global",
  path: "/home/.zcode/workflows/global-flow.workflow.yaml",
  kind: "declarative",
};
let projectRun: ZCodeSavedWorkflowRun = {
  runId: "run-project-1",
  name: "project-flow",
  status: "running",
  createdAt: 1,
  updatedAt: 2,
  spentTokens: 10,
  parentSessionId: "session-1",
  toolCallId: "launch-1",
  cwd: "/workspace",
  progress: {
    totalSteps: 2,
    settledSteps: 1,
    runningSteps: 1,
    failedSteps: 0,
    currentPhase: "修复",
  },
};
let runListCalls = 0;
let lastLaunch: { target: unknown; request: unknown } | null = null;

const services = {
  zcodeAgentService: {
    listSavedWorkflows: async (target: { scope?: "project" | "global" }) => ({
      workflows: [target.scope === "global" ? globalEntry : projectEntry],
      invalid: [],
      dir: target.scope === "global" ? "/home/.zcode/workflows" : "/workspace/.zcode/workflows",
    }),
    listSavedWorkflowRuns: async (target: { scope?: "project" | "global" }) => {
      runListCalls += 1;
      return { runs: target.scope === "global" ? [] : [projectRun] };
    },
    deleteSavedWorkflow: async () => ({ ok: true, path: "" }),
  },
  fileWatcherService: {
    watch: async () => ({ id: "watch-1" }),
    unwatch: async () => {},
    onDynamicChange: () => () => {},
  },
} as unknown as IServiceAccessor;

const fixtureWindow = window as typeof window & {
  __workflowFixture: {
    settle: () => void;
    runListCalls: () => number;
    recordLaunch: (target: unknown, request: unknown) => void;
    lastLaunch: () => { target: unknown; request: unknown } | null;
  };
};
fixtureWindow.__workflowFixture = {
  settle: () => {
    projectRun = {
      ...projectRun,
      status: "completed",
      updatedAt: 3,
      progress: undefined,
    };
  },
  runListCalls: () => runListCalls,
  recordLaunch: (target, request) => {
    lastLaunch = { target, request };
  },
  lastLaunch: () => lastLaunch,
};

createRoot(document.getElementById("root")!).render(
  <ZCodeIntlProvider initialLocale={locale}>
    <ServiceProvider services={services}>
      <TabStoreProvider>
        <TooltipProvider>
          <main className="min-h-screen bg-background p-4 text-foreground">
            <WorkflowPlusGroup
              scope="project"
              project={project}
              isCurrent
              refreshSeq={0}
              projects={[project]}
              activeProjectKey="/workspace"
              onStateChange={() => {}}
              onOpenEdit={() => {}}
              onOpenWorkflowRun={(run) => {
                document.body.dataset.openRun = run.runId;
              }}
            />
            <WorkflowPlusGroup
              scope="global"
              project={null}
              isCurrent={false}
              refreshSeq={0}
              projects={[project]}
              activeProjectKey="/workspace"
              onStateChange={() => {}}
              onOpenEdit={() => {}}
            />
          </main>
        </TooltipProvider>
      </TabStoreProvider>
    </ServiceProvider>
  </ZCodeIntlProvider>,
);
