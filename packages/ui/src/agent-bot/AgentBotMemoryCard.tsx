// 「这台 Bot 的记忆」卡（docs/agent-bot-design.md §8.6）：条数、最近更新、记忆行预览与手动进化。
// 纯展示 + 文件动作；进化开关与整理动作由设置视图传入，卡片自己不拉服务。
import { FolderOpen, Link2 } from "lucide-react";
import type { AgentBotMemoryState } from "@zcode/shared";
import { AgentBotFieldHint } from "@/agent-bot/AgentBotFormParts.js";
import { Button } from "@/components/ui/button.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { toast } from "@/components/ui/toast.js";

/** 记忆行形如 "- MM-DD 正文"；拆出日期与正文供卡片展示。 */
function splitMemoryLine(line: string): { date: string | null; text: string } {
  const match = /^-\s+(\d{2}-\d{2})\s+(.*)$/.exec(line.trim());
  return match
    ? { date: match[1] ?? null, text: match[2] ?? "" }
    : { date: null, text: line.replace(/^-\s+/, "").trim() };
}

export function AgentBotMemoryCard({
  state,
  busy,
  evolutionOn,
  expanded,
  onEvolveNow,
  onToggleExpanded,
}: {
  state: AgentBotMemoryState | null;
  /** 整理进行中；按钮置灰并显示进度文案。 */
  busy: boolean;
  /** 进化关着时「立即进化」没有意义，置灰。 */
  evolutionOn: boolean;
  /** 「查看全部」的展开状态；只在记忆超过预览条数时显示切换。 */
  expanded: boolean;
  onEvolveNow(): void;
  onToggleExpanded(visible: boolean): void;
}) {
  const { intl, locale } = useZCodeIntl();
  const platform = usePlatform();
  const msg = (id: string, values?: Record<string, string>) =>
    intl.formatMessage({ id }, values);

  async function openMemoryFolder(): Promise<void> {
    if (!state) return;
    const result = await platform.openInFileManager(state.memoryDir);
    if (!result.success && result.error) {
      toast(msg("agentBot.form.memory.openFolderFailed", { error: result.error }));
    }
  }

  async function copyMemoryPath(): Promise<void> {
    if (!state) return;
    await navigator.clipboard.writeText(state.memoryDir);
    toast(msg("agentBot.copiedPath", { path: state.memoryDir }));
  }

  return (
    <div
      data-testid="agent-bot-memory-card"
      className="flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-surface p-3"
    >
      <div className="flex min-w-0 flex-wrap items-baseline gap-2">
        <span className="text-ui-base font-medium text-foreground">
          {msg("agentBot.form.memory.title")}
        </span>
        {state ? (
          <span className="ml-auto text-ui-sm text-foreground-subtle">
            {msg("agentBot.form.memory.count", { count: String(state.count) })}
            {state.updatedAt
              ? ` · ${msg("agentBot.form.memory.updated", {
                  time: new Intl.DateTimeFormat(locale, {
                    dateStyle: "short",
                    timeStyle: "short",
                  }).format(state.updatedAt),
                })}`
              : ""}
          </span>
        ) : null}
      </div>
      <AgentBotFieldHint>{msg("agentBot.form.memory.hint")}</AgentBotFieldHint>
      {state?.paused && state.lastError ? (
        <p role="alert" className="text-ui-sm text-destructive">
          {msg("agentBot.form.memory.paused", { error: state.lastError })}
        </p>
      ) : null}
      {state && state.lines.length > 0 ? (
        <div className="flex min-w-0 flex-col">
          {(expanded ? state.lines : state.lines.slice(0, 3)).map((line, at) => {
            const parts = splitMemoryLine(line);
            return (
              <div
                key={`${at}-${line}`}
                className="flex min-w-0 gap-2 py-0.5 text-ui-sm text-foreground"
              >
                {parts.date ? (
                  <span className="w-10 shrink-0 text-foreground-subtle">{parts.date}</span>
                ) : null}
                <span className="min-w-0 flex-1 break-words">{parts.text}</span>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="text-ui-sm text-foreground-subtlest">{msg("agentBot.form.memory.empty")}</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          data-testid="agent-bot-memory-evolve"
          disabled={!evolutionOn || busy}
          onClick={onEvolveNow}
        >
          {busy ? msg("agentBot.form.memory.evolving") : msg("agentBot.form.memory.evolveNow")}
        </Button>
        {state && state.lines.length > 3 ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onToggleExpanded(!expanded)}
          >
            {msg(expanded ? "agentBot.form.memory.showLess" : "agentBot.form.memory.viewAll")}
          </Button>
        ) : null}
        <Button type="button" variant="ghost" size="sm" onClick={() => void openMemoryFolder()}>
          <FolderOpen className="size-3.5" aria-hidden="true" />
          {msg("agentBot.form.memory.openFolder")}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => void copyMemoryPath()}>
          <Link2 className="size-3.5" aria-hidden="true" />
          {msg("agentBot.form.memory.copyPath")}
        </Button>
      </div>
    </div>
  );
}
