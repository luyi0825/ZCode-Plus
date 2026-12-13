// Agent Bot 设置页表单共用的字段标签与说明；说明保持一行，整张表单在电脑上一屏放下。
import type { ReactNode } from "react";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";

export function AgentBotFieldLabel({
  children,
  optional,
}: {
  children: ReactNode;
  optional?: boolean;
}) {
  const { intl } = useZCodeIntl();
  return (
    <span className="mb-1.5 flex items-baseline gap-1.5 text-ui-base font-medium text-foreground-subtle">
      <span>{children}</span>
      {optional ? (
        <span className="text-ui-sm font-normal text-foreground-subtlest">
          {intl.formatMessage({ id: "agentBot.form.optional" })}
        </span>
      ) : null}
    </span>
  );
}

export function AgentBotFieldHint({ children }: { children: ReactNode }) {
  return <p className="mt-1 text-ui-sm text-foreground-subtle">{children}</p>;
}
