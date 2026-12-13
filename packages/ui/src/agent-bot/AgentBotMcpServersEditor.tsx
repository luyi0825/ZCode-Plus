// Bot 设置页的 MCP 区（docs/agent-bot-design.md §8.6）：每个 Bot 自己的 MCP 服务器列表。
// 草稿直接编辑受控数组，点页面「保存」才提交；仅内置后端可用，ACP 时整区禁用。
import { Plus, Trash2 } from "lucide-react";
import { memo, useState } from "react";
import type { AgentBotMcpServer } from "@zcode/shared";
import { AgentBotFieldHint, AgentBotFieldLabel } from "@/agent-bot/AgentBotFormParts.js";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { Textarea } from "@/components/ui/textarea.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";

type KeyValue = { name: string; value: string };

/** 键值对编辑成每行 KEY=VALUE；空行与没有 = 的行忽略，值里允许再出现 =。 */
function parseKeyValues(text: string): KeyValue[] {
  return text
    .split("\n")
    .map((line) => {
      const at = line.indexOf("=");
      if (at <= 0) return null;
      return { name: line.slice(0, at).trim(), value: line.slice(at + 1) };
    })
    .filter((item): item is KeyValue => item !== null && item.name !== "");
}

function formatKeyValues(items: readonly KeyValue[]): string {
  return items.map((item) => `${item.name}=${item.value}`).join("\n");
}

function summarize(server: AgentBotMcpServer): string {
  return server.type === "stdio" ? [server.command, ...server.args].join(" ") : server.url;
}

export const AgentBotMcpServersEditor = memo(function AgentBotMcpServersEditor({
  servers,
  disabled,
  onChange,
}: {
  servers: AgentBotMcpServer[];
  /** ACP 后端：MCP 不走注入链路，整区禁用。 */
  disabled: boolean;
  onChange(servers: AgentBotMcpServer[]): void;
}) {
  const { intl } = useZCodeIntl();
  const msg = (id: string) => intl.formatMessage({ id });
  const [expanded, setExpanded] = useState<number | null>(null);

  const patch = (index: number, next: AgentBotMcpServer) =>
    onChange(servers.map((server, at) => (at === index ? next : server)));

  const changeType = (server: AgentBotMcpServer, index: number, type: "stdio" | "http") => {
    if (type === server.type) return;
    // 切换类型只保留名称，其余字段按新类型重来，避免把命令当成 URL 带过去。
    patch(
      index,
      type === "stdio"
        ? { type, name: server.name, command: "", args: [], env: [] }
        : { type, name: server.name, url: "", headers: [] },
    );
  };

  return (
    <div className="min-w-0">
      <AgentBotFieldLabel optional>{msg("agentBot.mcp.label")}</AgentBotFieldLabel>
      <div className="flex min-w-0 flex-col gap-2">
        {servers.map((server, index) => {
          const open = expanded === index && !disabled;
          return (
            <div
              key={index}
              className="min-w-0 rounded-xl border border-border bg-surface px-3 py-2"
              data-testid={`agent-bot-mcp-server-${index}`}
            >
              <div className="flex min-w-0 items-center gap-2">
                <button
                  type="button"
                  disabled={disabled}
                  aria-expanded={open}
                  aria-label={msg("agentBot.mcp.edit")}
                  onClick={() => setExpanded(open ? null : index)}
                  className="flex min-w-0 flex-1 items-center gap-2 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/30 disabled:opacity-50"
                >
                  <span className="shrink-0 text-ui-sm text-foreground-subtle">
                    {server.type === "stdio" ? msg("agentBot.mcp.typeStdio") : "HTTP"}
                  </span>
                  <span className="shrink-0 text-ui-base text-foreground">
                    {server.name || msg("agentBot.mcp.unnamed")}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-ui-sm text-foreground-subtlest">
                    {summarize(server)}
                  </span>
                </button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={disabled}
                  aria-label={msg("agentBot.mcp.remove")}
                  onClick={() => {
                    if (expanded === index) setExpanded(null);
                    onChange(servers.filter((_, at) => at !== index));
                  }}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </div>
              {open ? (
                <div className="mt-2 grid min-w-0 gap-2 border-t border-border pt-2">
                  <div className="grid min-w-0 gap-2 sm:grid-cols-[1fr_1.6fr]">
                    <Input
                      value={server.name}
                      onChange={(event) => patch(index, { ...server, name: event.target.value })}
                      placeholder={msg("agentBot.mcp.namePlaceholder")}
                      aria-label={msg("agentBot.mcp.name")}
                    />
                    <Select
                      value={server.type}
                      onValueChange={(value) => changeType(server, index, value as "stdio" | "http")}
                    >
                      <SelectTrigger aria-label={msg("agentBot.mcp.type")} className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="stdio">{msg("agentBot.mcp.typeStdio")}</SelectItem>
                        <SelectItem value="http">HTTP</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  {server.type === "stdio" ? (
                    <>
                      <Input
                        value={[server.command, ...server.args].join(" ")}
                        onChange={(event) => {
                          // 命令行按空格拆成可执行命令与参数；不解析引号（spec §8.6）。
                          const [command = "", ...args] = event.target.value
                            .trim()
                            .split(/\s+/)
                            .filter(Boolean);
                          patch(index, { ...server, command, args });
                        }}
                        placeholder={msg("agentBot.mcp.commandPlaceholder")}
                        aria-label={msg("agentBot.mcp.command")}
                      />
                      <Textarea
                        value={formatKeyValues(server.env)}
                        onChange={(event) =>
                          patch(index, { ...server, env: parseKeyValues(event.target.value) })
                        }
                        placeholder={msg("agentBot.mcp.envPlaceholder")}
                        aria-label={msg("agentBot.mcp.env")}
                        rows={2}
                        className="bg-input font-mono text-ui-sm"
                      />
                    </>
                  ) : (
                    <>
                      <Input
                        value={server.url}
                        onChange={(event) => patch(index, { ...server, url: event.target.value })}
                        placeholder={msg("agentBot.mcp.urlPlaceholder")}
                        aria-label={msg("agentBot.mcp.url")}
                      />
                      <Textarea
                        value={formatKeyValues(server.headers)}
                        onChange={(event) =>
                          patch(index, { ...server, headers: parseKeyValues(event.target.value) })
                        }
                        placeholder={msg("agentBot.mcp.headersPlaceholder")}
                        aria-label={msg("agentBot.mcp.headers")}
                        rows={2}
                        className="bg-input font-mono text-ui-sm"
                      />
                    </>
                  )}
                </div>
              ) : null}
            </div>
          );
        })}
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled}
            data-testid="agent-bot-mcp-add"
            onClick={() => {
              onChange([...servers, { type: "stdio", name: "", command: "", args: [], env: [] }]);
              setExpanded(servers.length);
            }}
          >
            <Plus className="size-3.5" />
            {msg("agentBot.mcp.add")}
          </Button>
        </div>
      </div>
      <AgentBotFieldHint>
        {msg(disabled ? "agentBot.mcp.acpHint" : "agentBot.mcp.hint")}
      </AgentBotFieldHint>
    </div>
  );
});
