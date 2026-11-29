/**
 * 模型供应商自定义请求头（docs/model-provider-custom-headers.md）。
 * 行草稿属于设置页表单；权威值仍是 Personal Provider Overlay 的 api.headers。
 */
export interface ProviderHeaderRow {
  readonly id: string;
  readonly name: string;
  readonly value: string;
}

export type ProviderHeaderRowIssue = "invalid-name" | "duplicate-name";

/** RFC 7230 token：HTTP field-name 只允许这些 ASCII 字符。 */
const HEADER_NAME_TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

let headerRowSequence = 0;

export function createProviderHeaderRow(name = "", value = ""): ProviderHeaderRow {
  headerRowSequence += 1;
  return { id: `provider-header-${headerRowSequence}`, name, value };
}

/** 生效配置（含内置继承）→ 可编辑行；用户编辑即整体接管该供应商的静态头。 */
export function resolveProviderHeaderRows(
  headers: Readonly<Record<string, string>> | null | undefined,
): ProviderHeaderRow[] {
  return Object.entries(headers ?? {}).map(([name, value]) => createProviderHeaderRow(name, value));
}

function normalizeHeaderName(name: string): string {
  return name.trim();
}

/** 名称与值都为空的行视为“尚未填写的空行”，不参与保存也不报错。 */
function isEmptyHeaderRow(row: ProviderHeaderRow): boolean {
  return normalizeHeaderName(row.name).length === 0 && row.value.length === 0;
}

/**
 * 行内校验结果，索引与 rows 对齐。重复名称只标记后出现的行，
 * 保存时保留第一条，避免多次编辑后同一名称对应不同值。
 */
export function resolveProviderHeaderRowIssues(
  rows: readonly ProviderHeaderRow[],
): Array<ProviderHeaderRowIssue | null> {
  const issues: Array<ProviderHeaderRowIssue | null> = rows.map(() => null);
  const firstRowIndexByName = new Map<string, number>();
  rows.forEach((row, index) => {
    if (isEmptyHeaderRow(row)) return;
    const name = normalizeHeaderName(row.name);
    if (!HEADER_NAME_TOKEN_RE.test(name)) {
      issues[index] = "invalid-name";
      return;
    }
    const normalizedName = name.toLowerCase();
    if (firstRowIndexByName.has(normalizedName)) {
      issues[index] = "duplicate-name";
      return;
    }
    firstRowIndexByName.set(normalizedName, index);
  });
  return issues;
}

/**
 * 只序列化合法行：空行忽略、非法名称丢弃、大小写重复保留第一条。
 * 没有任何合法行时返回 null = 显式清空，不能退化成继承内置头。
 */
export function serializeProviderHeaderRows(
  rows: readonly ProviderHeaderRow[],
): Record<string, string> | null {
  const headers: Record<string, string> = {};
  const usedNames = new Set<string>();
  for (const row of rows) {
    const name = normalizeHeaderName(row.name);
    if (!name || !HEADER_NAME_TOKEN_RE.test(name)) continue;
    const normalizedName = name.toLowerCase();
    if (usedNames.has(normalizedName)) continue;
    usedNames.add(normalizedName);
    headers[name] = row.value;
  }
  return Object.keys(headers).length > 0 ? headers : null;
}

/** 请求头名不区分大小写；记录顺序不代表配置顺序，比较前统一按小写名排序。 */
export function areProviderHeadersEqual(
  left: Readonly<Record<string, string>> | null | undefined,
  right: Readonly<Record<string, string>> | null | undefined,
): boolean {
  const leftEntries = normalizeHeaderEntries(left);
  const rightEntries = normalizeHeaderEntries(right);
  if (leftEntries.length !== rightEntries.length) return false;
  return leftEntries.every(
    ([name, value], index) => name === rightEntries[index]?.[0] && value === rightEntries[index]?.[1],
  );
}

function normalizeHeaderEntries(
  headers: Readonly<Record<string, string>> | null | undefined,
): Array<[string, string]> {
  const byName = new Map<string, string>();
  for (const [name, value] of Object.entries(headers ?? {})) {
    // 与运行时 mergeModelRequestHeaders 一致：同名（忽略大小写）后写覆盖前写。
    byName.set(name.toLowerCase(), value);
  }
  return [...byName.entries()].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
}
