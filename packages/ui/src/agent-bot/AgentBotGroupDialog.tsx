// 新建群聊弹窗（docs/agent-bot-design.md §8.6）：群名称、成员多选、关联项目。
import { Plus } from "lucide-react";
import { useState, type FormEvent } from "react";
import type { AgentBotListItem } from "@zcode/shared";
import type { AgentBotWorkspaceOption } from "@/agent-bot/contract.js";
import { AgentBotAvatar } from "@/agent-bot/AgentBotAvatar.js";
import { AgentBotFieldHint, AgentBotFieldLabel } from "@/agent-bot/AgentBotFormParts.js";
import { Button } from "@/components/ui/button.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "@/components/ui/dialog.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { toast } from "@/components/ui/toast.js";
import { Input } from "@/components/ui/input.js";
import { useServices } from "@/hooks/useServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";

/** Radix Select 的选项值不能为空字符串，用哨兵表示「不关联项目」。 */
const NO_PROJECT = "none";
/** 群至少需要两个成员，与服务端 schema 的下限一致。 */
const MIN_GROUP_MEMBERS = 2;

export function AgentBotGroupDialog({
  bots,
  workspaceOptions,
  onClose,
}: {
  bots: AgentBotListItem[];
  workspaceOptions: AgentBotWorkspaceOption[];
  onClose(): void;
}) {
  const { agentBotGroupService } = useServices();
  const { intl } = useZCodeIntl();
  const [name, setName] = useState("");
  const [memberBotIds, setMemberBotIds] = useState<string[]>([]);
  const [projectValue, setProjectValue] = useState(NO_PROJECT);
  const [invalid, setInvalid] = useState(false);
  const [saving, setSaving] = useState(false);
  const msg = (id: string, values?: Record<string, string>) => intl.formatMessage({ id }, values);
  const enoughBots = bots.length >= MIN_GROUP_MEMBERS;

  const toggleMember = (botId: string, checked: boolean) => {
    setMemberBotIds((current) =>
      checked ? [...current, botId] : current.filter((id) => id !== botId),
    );
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName || memberBotIds.length < MIN_GROUP_MEMBERS) {
      setInvalid(true);
      return;
    }
    const project = workspaceOptions.find((option) => option.workspacePath === projectValue);
    setSaving(true);
    try {
      const group = await agentBotGroupService.createGroup({
        name: trimmedName,
        memberBotIds,
        ...(project
          ? {
              workspacePath: project.workspacePath,
              ...(project.workspaceIdentity
                ? { workspaceIdentity: project.workspaceIdentity }
                : {}),
            }
          : {}),
      });
      toast(msg("agentBot.groupDialog.created", { name: group.name }));
      onClose();
    } catch (error) {
      logger.warn("[agent-bot] 新建群聊失败", { error: String(error) });
      toast(
        msg("agentBot.actionFailed", {
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        data-testid="agent-bot-group-dialog"
        className="max-h-dvh overflow-y-auto sm:max-w-md"
      >
        <DialogTitle className="pr-8 text-ui-lg font-semibold">
          {msg("agentBot.newGroup")}
        </DialogTitle>
        <form className="grid min-w-0 gap-3" onSubmit={(event) => void handleSubmit(event)}>
          <div className="min-w-0">
            <AgentBotFieldLabel>{msg("agentBot.groupDialog.name")}</AgentBotFieldLabel>
            <Input
              size="lg"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={msg("agentBot.groupDialog.namePlaceholder")}
              aria-label={msg("agentBot.groupDialog.name")}
              autoFocus
            />
          </div>
          <div className="min-w-0">
            <AgentBotFieldLabel>{msg("agentBot.groupDialog.members")}</AgentBotFieldLabel>
            <div className="grid min-w-0 gap-1">
              {bots.map((bot) => {
                const checked = memberBotIds.includes(bot.id);
                return (
                  <label
                    key={bot.id}
                    className="flex h-8 cursor-pointer items-center gap-2 rounded-md px-2 hover:bg-hover"
                  >
                    <Checkbox
                      checked={checked}
                      aria-label={bot.name}
                      onCheckedChange={(value) => toggleMember(bot.id, value === true)}
                    />
                    <AgentBotAvatar name={bot.name} avatar={bot.avatar} className="size-5 rounded-sm" />
                    <span className="min-w-0 truncate text-ui-base text-foreground">
                      {bot.name}
                    </span>
                  </label>
                );
              })}
            </div>
            {!enoughBots ? (
              <p className="mt-1 text-ui-sm text-foreground-subtle">
                {msg("agentBot.groupDialog.needMoreBots")}
              </p>
            ) : (
              <AgentBotFieldHint>{msg("agentBot.groupDialog.membersHint")}</AgentBotFieldHint>
            )}
          </div>
          <div className="min-w-0">
            <AgentBotFieldLabel>{msg("agentBot.groupDialog.project")}</AgentBotFieldLabel>
            <Select value={projectValue} onValueChange={setProjectValue}>
              <SelectTrigger size="lg" className="w-full min-w-0 justify-between">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_PROJECT}>{msg("agentBot.groupDialog.noProject")}</SelectItem>
                {workspaceOptions.map((option) => (
                  <SelectItem key={option.workspacePath} value={option.workspacePath}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <AgentBotFieldHint>{msg("agentBot.groupDialog.projectHint")}</AgentBotFieldHint>
          </div>
          {invalid ? (
            <p role="alert" className="text-ui-sm text-destructive">
              {msg("agentBot.groupDialog.invalid")}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              {msg("common.cancel")}
            </Button>
            <Button type="submit" disabled={saving || !enoughBots}>
              <Plus className="size-3.5" />
              {msg("agentBot.groupDialog.submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
