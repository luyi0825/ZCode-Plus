// 从项目导入仓库弹窗（2026-12-04 用户需求）：选项目 → 扫描勾选 → 批量加入注册表。
// 纯展示组件：清单/状态/动作全部由 useRepoImport 注入；文案沿用本模块弹窗硬编码中文惯例
//（与 AddRepoDialog 同区域同口径）。去重展示：同身份多克隆合一行列全部位置；
// 已添加标「已添加」不可勾；身份解析失败标原因不可勾。
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import type { RepoImportCandidate, RepoImportProject } from "./useRepoImport.js";

const selectClass =
  "h-8 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-ui-base text-foreground outline-none";

export function ImportReposDialog({
  projects,
  selectedProject,
  scanning,
  scanError,
  candidates,
  addedKeys,
  sameNameKeys,
  checkedKeys,
  allSelected,
  importing,
  unavailable,
  onSelectProject,
  onToggle,
  onToggleAll,
  onConfirm,
  onClose,
}: {
  projects: RepoImportProject[];
  selectedProject: string | null;
  scanning: boolean;
  scanError: string | null;
  candidates: RepoImportCandidate[];
  addedKeys: ReadonlySet<string>;
  /** 地址不同但同名同实例（老地址迁移场景）：禁勾并标「同名仓库已在列表」。 */
  sameNameKeys: ReadonlySet<string>;
  checkedKeys: ReadonlySet<string>;
  allSelected: boolean;
  importing: boolean;
  /** 当前 Host 无评审服务：整弹窗不可导入（提示口径与添加仓库一致）。 */
  unavailable: boolean;
  onSelectProject: (name: string) => void;
  onToggle: (key: string) => void;
  onToggleAll: () => void;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const selectableCount = candidates.filter(
    (row) => row.identity !== null && !addedKeys.has(row.key) && !sameNameKeys.has(row.key),
  ).length;
  const checkedCount = checkedKeys.size;
  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-10"
      role="dialog"
      aria-modal="true"
    >
      <div className="flex max-h-[80vh] w-full max-w-2xl flex-col rounded-2xl border border-border bg-background p-5">
        <h2 className="text-lg font-medium text-foreground">从项目导入仓库</h2>
        <div className="mt-1 text-ui-base text-foreground-subtle">
          选一个项目，勾选它关联目录下的 git 仓库批量加入左侧列表；同一仓库的多处克隆只算一条。
        </div>

        <div className="mt-3 flex items-center gap-3 rounded-lg border border-border/60 px-3 py-2">
          <span className="w-16 flex-none text-ui-base text-foreground-subtle">项目</span>
          <select
            className={selectClass}
            value={selectedProject ?? ""}
            onChange={(event) => onSelectProject(event.target.value)}
            aria-label="导入项目"
          >
            {projects.length === 0 ? <option value="">（无本地项目）</option> : null}
            {projects.map((project) => (
              <option key={`import-proj:${project.name}`} value={project.name}>
                {project.name}
              </option>
            ))}
          </select>
          <span className="ml-auto flex-none text-ui-xs text-foreground-subtlest">
            扫描关联目录 + 一层子文件夹
          </span>
        </div>

        {scanError ? (
          <div className="mt-3 rounded-xl border border-border/60 bg-background-secondary px-3 py-2 text-ui-xs text-destructive">
            {scanError}
          </div>
        ) : null}

        <div className="mt-3 min-h-0 flex-1 overflow-y-auto">
          {scanning ? (
            <div className="rounded-xl border border-border/60 bg-background-secondary px-3 py-4 text-ui-xs text-foreground-subtle">
              正在扫描 git 仓库…
            </div>
          ) : candidates.length === 0 && !scanError ? (
            <div className="rounded-xl border border-border/60 bg-background-secondary px-3 py-4 text-ui-xs text-foreground-subtle">
              未在该项目的关联目录发现 git 仓库。
            </div>
          ) : (
            <div className="rounded-xl border border-border/60">
              <label className="flex items-center gap-2 border-b border-border/60 px-3 py-2 text-ui-xs text-foreground-subtle">
                <input
                  type="checkbox"
                  className="size-3.5"
                  checked={allSelected}
                  onChange={onToggleAll}
                  aria-label="全选可导入仓库"
                />
                全选可导入（{selectableCount} 个）
              </label>
              {candidates.map((row) => {
                const added = addedKeys.has(row.key);
                const sameName = sameNameKeys.has(row.key);
                const noIdentity = row.identity === null;
                const disabled = added || sameName || noIdentity || unavailable;
                return (
                  <label
                    key={row.key}
                    className={cn(
                      "flex items-start gap-2 border-b border-border/40 px-3 py-2 last:border-b-0",
                      disabled ? "opacity-60" : "cursor-pointer hover:bg-hover",
                    )}
                  >
                    <input
                      type="checkbox"
                      className="mt-0.5 size-3.5"
                      checked={checkedKeys.has(row.key)}
                      disabled={disabled}
                      onChange={() => onToggle(row.key)}
                      aria-label={`导入 ${row.name}`}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-ui-base font-medium text-foreground">
                        {row.name}
                      </span>
                      <span className="block truncate font-mono text-ui-xs text-foreground-subtlest">
                        {row.paths.join(" · ")}
                        {row.paths.length > 1 ? `（${row.paths.length} 处克隆）` : ""}
                      </span>
                      {added ? (
                        <span className="mt-0.5 inline-block rounded-full bg-background-secondary px-2 py-0.5 text-ui-xs text-foreground-subtle">
                          已在列表
                        </span>
                      ) : null}
                      {sameName ? (
                        <span className="mt-0.5 inline-block rounded-full bg-background-secondary px-2 py-0.5 text-ui-xs text-foreground-subtle">
                          同名仓库已在列表（本地登记的是迁移前老地址，建议先更新克隆地址）
                        </span>
                      ) : null}
                      {noIdentity ? (
                        <span className="mt-0.5 inline-block rounded-full bg-background-secondary px-2 py-0.5 text-ui-xs text-foreground-subtle">
                          无法识别远程地址（origin 缺失或不可解析）
                        </span>
                      ) : null}
                    </span>
                  </label>
                );
              })}
            </div>
          )}
        </div>

        <div className="mt-4 flex justify-end gap-2">
          <Button
            type="button"
            variant="secondary"
            size="lg"
            className="h-9 px-4"
            onClick={onClose}
          >
            取消
          </Button>
          <Button
            type="button"
            size="lg"
            className="h-9 px-4"
            data-testid="import-confirm"
            disabled={importing || unavailable || checkedCount === 0}
            onClick={onConfirm}
          >
            {importing ? "导入中…" : `导入${checkedCount > 0 ? ` ${checkedCount} 个仓库` : ""}`}
          </Button>
        </div>
      </div>
    </div>
  );
}
