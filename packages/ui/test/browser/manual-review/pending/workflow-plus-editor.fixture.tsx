import { createRoot } from "react-dom/client";
import type { IServiceAccessor } from "@zcode/services";
import { SavedWorkflowEditor } from "@/settings/saved-workflows/SavedWorkflowEditor.js";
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
let lastSaved: { name: string; definition: unknown } | null = null;

const services = {
  zcodeAgentService: {
    listCustomAcpAgents: async () => [
      { id: "custom-acp", displayName: "Custom ACP", command: "custom-acp", args: [] },
    ],
    listAcpAgentDisabledIds: async () => [],
    listAcpAgentModels: async ({ agentBackendId }: { agentBackendId: string }) => ({
      models:
        agentBackendId === "codex"
          ? [
              { modelId: "gpt-5.2-codex", name: "GPT-5.2 Codex" },
              { modelId: "gpt-5.2", name: "GPT-5.2" },
            ]
          : [{ modelId: "pi-default", name: "Pi Default" }],
      currentModelId: agentBackendId === "codex" ? "gpt-5.2-codex" : "pi-default",
      effortLevels: ["low", "high"],
      configOptions:
        agentBackendId === "codex"
          ? [
              {
                id: "thought_level",
                name: "Thought",
                type: "select",
                category: "thought_level",
                options: [
                  { value: "low", name: "Low" },
                  { value: "high", name: "High" },
                ],
              },
            ]
          : [],
    }),
    getSavedWorkflow: async () => ({
      ok: true,
      kind: "declarative",
      definition: {
        description: "审查与修复",
        steps: [
          {
            name: "审查",
            backend: "native",
            model: "fixture/fixture-model$low",
            prompt: "审查当前改动",
          },
        ],
      },
    }),
    getSkillReferenceCatalog: async () => ({
      skills: [
        { id: "review", name: "open-code-review", description: "Review code changes" },
        { id: "senior", name: "my-senior-engineering", description: "Engineering practices" },
      ],
      authority: null,
    }),
    putSavedWorkflow: async (input: { name: string; definition: unknown }) => {
      lastSaved = input;
      return {
        ok: true,
        path: `/workspace/.zcode/workflows/${input.name}.workflow.yaml`,
        scope: "project",
      };
    },
  },
  modelSelectionService: {
    getView: async () => ({
      revision: 1,
      providers: [
        {
          providerId: "fixture",
          providerName: "Fixture",
          config: { api: { type: "openai-completions", baseUrl: "https://fixture.invalid" } },
          models: [
            {
              modelId: "fixture-model",
              config: {
                enabled: true,
                optionSpecs: { reasoningLevel: { values: ["low", "high"], map: "{}" } },
              },
            },
          ],
        },
      ],
    }),
    onDidChange: () => ({ dispose: () => {} }),
  },
} as unknown as IServiceAccessor;

const fixtureWindow = window as typeof window & {
  __workflowEditorFixture: {
    lastSaved: () => { name: string; definition: unknown } | null;
  };
};
fixtureWindow.__workflowEditorFixture = {
  lastSaved: () => lastSaved,
};

createRoot(document.getElementById("root")!).render(
  <ZCodeIntlProvider initialLocale={locale}>
    <ServiceProvider services={services}>
      <TabStoreProvider>
        <TooltipProvider>
          <main className="min-h-screen bg-background p-4 text-foreground sm:p-6">
            <SavedWorkflowEditor
              projects={[project]}
              activeProjectKey="/workspace"
              target={{ scope: "project", workspaceKey: "/workspace", name: "review-flow" }}
              onBack={() => {}}
              onSaved={() => {
                document.body.dataset.saved = "true";
              }}
            />
          </main>
        </TooltipProvider>
      </TabStoreProvider>
    </ServiceProvider>
  </ZCodeIntlProvider>,
);
