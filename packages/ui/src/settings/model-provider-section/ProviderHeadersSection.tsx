import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { Plus, Trash2 } from "lucide-react";
import {
  TID_MODEL_PROVIDER_ADD_HEADER_BUTTON,
  TID_MODEL_PROVIDER_HEADER_DELETE_BUTTON,
  TID_MODEL_PROVIDER_HEADER_NAME_INPUT,
  TID_MODEL_PROVIDER_HEADER_VALUE_INPUT,
  testId,
} from "@zcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { TECHNICAL_INPUT_ATTRIBUTES } from "@/lib/technicalInputAttributes.js";
import {
  createProviderHeaderRow,
  resolveProviderHeaderRowIssues,
  type ProviderHeaderRow,
  type ProviderHeaderRowIssue,
} from "./ProviderHeaders.js";

/**
 * 供应商自定义请求头编辑区（docs/model-provider-custom-headers.md）。
 * 行草稿由调用方持有并负责自动保存；本组件只做展示与增删改。
 */
export function ProviderHeadersSection({
  rows,
  onChange,
  onBlur,
  onKeyDown,
}: {
  rows: readonly ProviderHeaderRow[];
  onChange: (rows: ProviderHeaderRow[]) => void;
  onBlur: () => void;
  onKeyDown?: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
}) {
  const { intl } = useZCodeIntl();
  const issues = resolveProviderHeaderRowIssues(rows);
  const nameLabel = intl.formatMessage({ id: "settings.modelProvider.headerName" });
  const valueLabel = intl.formatMessage({ id: "settings.modelProvider.headerValue" });

  const resolveIssueMessage = (issue: ProviderHeaderRowIssue) =>
    intl.formatMessage({
      id:
        issue === "duplicate-name"
          ? "settings.modelProvider.headerNameDuplicate"
          : "settings.modelProvider.headerNameInvalid",
    });

  const updateRow = (index: number, patch: Partial<ProviderHeaderRow>) => {
    onChange(rows.map((row, rowIndex) => (rowIndex === index ? { ...row, ...patch } : row)));
  };

  const removeRow = (index: number) => {
    onChange(rows.filter((_row, rowIndex) => rowIndex !== index));
  };

  return (
    <div>
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <span className="text-ui-base text-foreground-subtle">
          {intl.formatMessage({ id: "settings.modelProvider.customHeaders" })}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid={TID_MODEL_PROVIDER_ADD_HEADER_BUTTON}
          onClick={() => onChange([...rows, createProviderHeaderRow()])}
        >
          <Plus data-icon="inline-start" aria-hidden="true" />
          {intl.formatMessage({ id: "settings.modelProvider.addHeader" })}
        </Button>
      </div>
      {rows.length > 0 ? (
        <div className="space-y-2">
          {rows.map((row, index) => {
            const issue = issues[index] ?? null;
            return (
              <div key={row.id}>
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <Input
                    {...TECHNICAL_INPUT_ATTRIBUTES}
                    type="text"
                    size="lg"
                    className="min-w-0 flex-1"
                    aria-label={nameLabel}
                    aria-invalid={issue ? true : undefined}
                    placeholder={intl.formatMessage({
                      id: "settings.modelProvider.headerNamePlaceholder",
                    })}
                    data-testid={testId(TID_MODEL_PROVIDER_HEADER_NAME_INPUT, String(index))}
                    value={row.name}
                    onChange={(event) => updateRow(index, { name: event.target.value })}
                    onBlur={onBlur}
                    onKeyDown={onKeyDown}
                  />
                  <Input
                    {...TECHNICAL_INPUT_ATTRIBUTES}
                    type="text"
                    size="lg"
                    className="min-w-0 flex-1"
                    aria-label={valueLabel}
                    placeholder={valueLabel}
                    data-testid={testId(TID_MODEL_PROVIDER_HEADER_VALUE_INPUT, String(index))}
                    value={row.value}
                    onChange={(event) => updateRow(index, { value: event.target.value })}
                    onBlur={onBlur}
                    onKeyDown={onKeyDown}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-lg"
                    aria-label={intl.formatMessage({ id: "settings.modelProvider.deleteHeader" })}
                    data-testid={testId(TID_MODEL_PROVIDER_HEADER_DELETE_BUTTON, String(index))}
                    onClick={() => removeRow(index)}
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                </div>
                {issue ? (
                  <p className="mt-1 text-ui-sm leading-5 text-destructive" role="alert">
                    {resolveIssueMessage(issue)}
                  </p>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : (
        <p className="text-ui-sm leading-5 text-foreground-subtle">
          {intl.formatMessage({ id: "settings.modelProvider.customHeadersEmpty" })}
        </p>
      )}
      <p className="mt-1 text-ui-sm leading-5 text-foreground-subtle">
        {intl.formatMessage({ id: "settings.modelProvider.customHeadersHint" })}
      </p>
    </div>
  );
}
