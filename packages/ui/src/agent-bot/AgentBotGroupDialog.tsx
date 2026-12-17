// 群聊弹窗（docs/agent-bot-design.md §8.6）：新建时编辑群名称、成员与关联项目；
// 传入 group 时只编辑成员，供侧栏「群成员配置」复用同一套多选。
import { Plus } from "lucide-react";
import { useState, type FormEvent } from "react";
import type { AgentBotGroupRecord, AgentBotListItem } from "@zcode/shared";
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
  workspaceOptions = [],
  group,
  onClose,
}: {
  bots: readonly AgentBotListItem[];
  workspaceOptions?: AgentBotWorkspaceOption[];
  /** 传入时为群成员配置；不传时新建群聊。 */
  group?: Pick<AgentBotGroupRecord, "id" | "name" | "memberBotIds">;
  onClose(): void;
}) {
  const { agentBotGroupService } = useServices();
  const { intl } = useZCodeIntl();
  const [name, setName] = useState("");
  // 已删除的成员不能带回提交：服务端会拒绝不存在的 Bot。
  const [memberBotIds, setMemberBotIds] = useState<string[]>(() =>
    (group?.memberBotIds ?? []).filter((botId) => bots.some((bot) => bot.id === botId)),
  );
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
    const invalid = group
      ? memberBotIds.length < MIN_GROUP_MEMBERS
      : !trimmedName || memberBotIds.length < MIN_GROUP_MEMBERS;
    if (invalid) {
      setInvalid(true);
      return;
    }
    const project = workspaceOptions.find((option) => option.workspacePath === projectValue);
    setSaving(true);
    try {
      if (group) {
        const updated = await agentBotGroupService.updateGroup(group.id, { memberBotIds });
        toast(msg("agentBot.groupDialog.membersUpdated", { name: updated.name }));
      } else {
        const created = await agentBotGroupService.createGroup({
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
        toast(msg("agentBot.groupDialog.created", { name: created.name }));
      }
      onClose();
    } catch (error) {
      logger.warn(group ? "[agent-bot] 更新群成员失败" : "[agent-bot] 新建群聊失败", {
        error: String(error),
      });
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
          {msg(group ? "agentBot.groupDialog.membersTitle" : "agentBot.newGroup")}
        </DialogTitle>
        <form className="grid min-w-0 gap-3" onSubmit={(event) => void handleSubmit(event)}>
          {group ? null : (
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
          )}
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
              <AgentBotFieldHint>
                {msg(
                  group
                    ? "agentBot.groupDialog.membersEditHint"
                    : "agentBot.groupDialog.membersHint",
                )}
              </AgentBotFieldHint>
            )}
          </div>
          {group ? null : (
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
          )}
          {invalid ? (
            <p role="alert" className="text-ui-sm text-destructive">
              {msg(
                group ? "agentBot.groupDialog.membersInvalid" : "agentBot.groupDialog.invalid",
              )}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              {msg("common.cancel")}
            </Button>
            <Button type="submit" disabled={saving || !enoughBots}>
              {group ? null : <Plus className="size-3.5" />}
              {msg(group ? "agentBot.groupDialog.saveMembers" : "agentBot.groupDialog.submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
