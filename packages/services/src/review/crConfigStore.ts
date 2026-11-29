import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { CrConfig, CrConfigScope } from "@zcode/shared";
import { atomicWriteText, withAtomicFileLock } from "../fs/atomicFileUtils.js";
import { getDataBaseDir } from "../paths.js";
import { createServiceLogger } from "../logger/serviceLogger.js";

/**
 * 仓库 / 项目级 CR 默认配置的本机持久化（docs/git/code-review-menu-design.md §10.3）。
 * 落 `<dataBaseDir>/reviews/cr-config.json`（全局单文件，按 scope 键分桶）；
 * 本机状态，不跨设备同步。继承顺序 MR/目录 → 仓库 → 项目 → 内置默认由 UI 侧解析。
 */

const logger = createServiceLogger("crConfigStore");

const crConfigSchema = z.object({
  workflow: z.string(),
  skill: z.string().optional(),
  customPrompt: z.string().optional(),
  acp: z.string().optional(),
  model: z.string().optional(),
  thinking: z.string().optional(),
});

const crConfigFileSchema = z.object({
  version: z.literal(1),
  configs: z.record(z.string(), crConfigSchema),
});

type CrConfigFile = z.infer<typeof crConfigFileSchema>;

function getCrConfigFile(): string {
  return join(getDataBaseDir(), "reviews", "cr-config.json");
}

/** scope → 稳定存储键；remote 键编码 host（github|gitlab），读回不丢平台信息。 */
export function crConfigScopeKey(scope: CrConfigScope): string {
  if (scope.kind === "repo") {
    return `repo:${scope.repoRoot}`;
  }
  if (scope.kind === "project") {
    return `project:${scope.hostId}:${scope.projectId}`;
  }
  return `remote:${scope.identity.host}:${scope.identity.hostname ?? ""}:${scope.identity.owner}/${scope.identity.repo}`;
}

/** 存储键 → scope（读回用）；键由 crConfigScopeKey 生成，前缀互斥不歧义。 */
export function crConfigScopeFromKey(key: string): CrConfigScope {
  if (key.startsWith("repo:")) {
    return { kind: "repo", repoRoot: key.slice("repo:".length) };
  }
  if (key.startsWith("project:")) {
    const rest = key.slice("project:".length);
    const separator = rest.indexOf(":");
    return {
      kind: "project",
      hostId: separator >= 0 ? rest.slice(0, separator) : rest,
      projectId: separator >= 0 ? rest.slice(separator + 1) : "",
    };
  }
  // remote:<host>:<hostname>:<owner>/<repo>；owner 可含斜杠（GitLab subgroup），最后一段为仓库名。
  const rest = key.slice("remote:".length);
  const [host = "gitlab", hostname = "", ...ownerRepoParts] = rest.split(":");
  const ownerRepo = ownerRepoParts.join(":");
  const slashIndex = ownerRepo.lastIndexOf("/");
  return {
    kind: "remote-repo",
    identity: {
      host: host === "github" ? "github" : "gitlab",
      ...(hostname ? { hostname } : {}),
      owner: slashIndex > 0 ? ownerRepo.slice(0, slashIndex) : ownerRepo,
      repo: slashIndex > 0 ? ownerRepo.slice(slashIndex + 1) : ownerRepo,
    },
  };
}

async function readCrConfigFile(): Promise<CrConfigFile> {
  let raw: string;
  try {
    raw = await readFile(getCrConfigFile(), "utf-8");
  } catch {
    return { version: 1, configs: {} };
  }
  try {
    return crConfigFileSchema.parse(JSON.parse(raw));
  } catch (cause) {
    logger.warn(undefined, "invalid cr-config json, treating as empty:", cause);
    return { version: 1, configs: {} };
  }
}

export async function listCrConfigs(): Promise<CrConfigFile["configs"]> {
  const file = await readCrConfigFile();
  return file.configs;
}

/** config 为 null 表示删除该 scope 的配置（回退继承默认）。 */
export async function setCrConfig(scope: CrConfigScope, config: CrConfig | null): Promise<void> {
  const filePath = getCrConfigFile();
  await withAtomicFileLock(filePath, async () => {
    const current = await readCrConfigFile();
    const key = crConfigScopeKey(scope);
    const configs = { ...current.configs };
    if (config === null) {
      delete configs[key];
    } else {
      configs[key] = config;
    }
    await atomicWriteText(
      filePath,
      JSON.stringify({ version: 1, configs } satisfies CrConfigFile, null, 2),
      { useFileLock: false },
    );
  });
}
