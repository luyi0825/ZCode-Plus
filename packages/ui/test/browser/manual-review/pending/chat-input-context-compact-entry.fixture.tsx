import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { IServiceAccessor } from "@zcode/services";
import type { ZCodeContextUsageBreakdownItem, ZCodeProvider } from "@zcode/shared";
import { ServiceProvider } from "@/hooks/useServices.js";
import { ZCodeIntlProvider, useZCodeIntl } from "@/i18n/IntlProvider.js";
import { ChatContextUsage } from "@/chat-input-toolbar/contextUsage.jsx";
import { parseV4VisibleSlashCommand } from "@/v4/slashCommands.js";
import "@/styles.css";

const params = new URLSearchParams(location.search);
const theme = params.get("theme") === "light" ? "light" : "dark";
const locale = params.get("locale") === "zh-CN" ? "zh-CN" : "en-US";
const compressionDisabled = params.get("disabled") === "1";
document.documentElement.className = `${theme} theme-zai-${theme}`;

const services = {} as unknown as IServiceAccessor;

const taskUsage = {
  used: 85_000,
  size: 200_000,
  cache: { hitRate: 0.92 },
  breakdown: [
    { source: "messages", chars: 52_500 },
    { source: "system_prompt", chars: 12_000 },
    { source: "tool_prompt", chars: 8_500 },
  ] as ZCodeContextUsageBreakdownItem[],
};

function Panel({ onSent }: { onSent: (command: string) => void }) {
  const { intl, locale: activeLocale } = useZCodeIntl();
  return (
    <ChatContextUsage
      taskUsage={taskUsage}
      selectedProvider={{ id: "fixture-provider" } as unknown as ZCodeProvider}
      intl={intl}
      locale={activeLocale}
      onSendCompressionCommand={onSent}
      compressionDisabled={compressionDisabled}
    />
  );
}

function Fixture() {
  const [sent, setSent] = useState<string[]>([]);
  return (
    <ZCodeIntlProvider initialLocale={locale}>
      <ServiceProvider services={services}>
        <button type="button" data-testid="compact-entry-background" className="fixed left-2 top-2">
          background
        </button>
        <div className="flex min-h-360px items-end justify-center pb-10">
          <Panel onSent={(command) => setSent((previous) => [...previous, command])} />
        </div>
        <output data-testid="compact-entry-sent" className="block">
          {JSON.stringify(sent)}
        </output>
        <output data-testid="compact-entry-parsed" className="block">
          {JSON.stringify([
            parseV4VisibleSlashCommand("/compact"),
            parseV4VisibleSlashCommand("/compress 重点保留测试输出"),
          ])}
        </output>
      </ServiceProvider>
    </ZCodeIntlProvider>
  );
}

createRoot(document.getElementById("root")!).render(<Fixture />);
