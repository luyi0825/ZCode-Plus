// Bot 设置页的技能选择：候选收进浮层，页面只保留已选清单，避免技能多时用按钮墙撑满能力页。
import { Check, Plus, X } from "lucide-react";
import type { ZCodeSkillReferenceCatalogEntry } from "@zcode/shared";
import { AgentBotFieldHint, AgentBotFieldLabel } from "@/agent-bot/AgentBotFormParts.js";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";

export function AgentBotSkillsField({
  options,
  selected,
  loading,
  onToggle,
}: {
  options: readonly ZCodeSkillReferenceCatalogEntry[];
  selected: readonly string[];
  loading: boolean;
  onToggle(skillName: string): void;
}) {
  const { intl } = useZCodeIntl();
  const msg = (id: string, values?: Record<string, string>) =>
    intl.formatMessage({ id }, values);
  const descriptions = new Map(options.map((option) => [option.name, option.description]));
  // 已选但当前目录里已不存在的技能排在最后，仍允许用户看到并取消，不能在换工作区时静默丢失。
  const names = [
    ...descriptions.keys(),
    ...selected.filter((skillName) => !descriptions.has(skillName)),
  ];

  return (
    <div className="min-w-0">
      <div className="flex items-start justify-between gap-3">
        <AgentBotFieldLabel optional>{msg("agentBot.form.skills")}</AgentBotFieldLabel>
        <Popover>
          <PopoverTrigger asChild>
            <Button type="button" variant="outline" size="sm">
              <Plus className="size-3.5" aria-hidden="true" />
              {msg("agentBot.form.skillsAdd")}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-80 p-1">
            <div className="max-h-60 overflow-y-auto">
              {loading ? (
                <p className="px-2 py-1.5 text-ui-sm text-foreground-subtle">
                  {msg("workflows.editor.step.skills.loading")}
                </p>
              ) : null}
              {!loading && names.length === 0 ? (
                <p className="px-2 py-1.5 text-ui-sm text-foreground-subtle">
                  {msg("workflows.editor.step.skills.empty")}
                </p>
              ) : null}
              {!loading
                ? names.map((skillName) => {
                    const checked = selected.includes(skillName);
                    const description = descriptions.get(skillName);
                    return (
                      <button
                        key={skillName}
                        type="button"
                        role="checkbox"
                        aria-checked={checked}
                        className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left outline-none hover:bg-hover focus-visible:bg-hover"
                        onClick={() => onToggle(skillName)}
                      >
                        <span
                          className={cn(
                            "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-sm border",
                            checked
                              ? "border-primary bg-primary text-primary-foreground"
                              : "border-input-border bg-input",
                          )}
                          aria-hidden="true"
                        >
                          {checked ? <Check className="size-3" /> : null}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-ui-base text-foreground">
                            {skillName}
                          </span>
                          {description ? (
                            <span className="block truncate text-ui-sm text-foreground-subtle">
                              {description}
                            </span>
                          ) : null}
                        </span>
                      </button>
                    );
                  })
                : null}
            </div>
          </PopoverContent>
        </Popover>
      </div>
      {selected.length > 0 ? (
        <div
          className="mt-2 divide-y divide-border rounded-lg border border-border px-2"
          data-testid="agent-bot-skills-selected"
        >
          {selected.map((skillName) => (
            <div key={skillName} className="flex h-8 min-w-0 items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-ui-base text-foreground">
                {skillName}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={msg("agentBot.form.removeSkill", { name: skillName })}
                onClick={() => onToggle(skillName)}
              >
                <X className="size-3.5" aria-hidden="true" />
              </Button>
            </div>
          ))}
        </div>
      ) : (
        <p className="mt-1 text-ui-sm text-foreground-subtlest">
          {msg("agentBot.form.skillsEmpty")}
        </p>
      )}
      <AgentBotFieldHint>{msg("agentBot.form.skillsHint")}</AgentBotFieldHint>
    </div>
  );
}
