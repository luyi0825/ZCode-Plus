import { spawn } from "node:child_process";

/**
 * gh / glab CLI 的进程执行封装（docs/git/code-review-menu-design.md D1）。
 * 凭据由 CLI 自己管理，这里只做 spawn + 输出收集 + JSON 解析，不接触 Token。
 */

export interface CliRunOptions {
  cwd: string;
  args: string[];
  /** stdin 输入（评论正文走 stdin，避免参数长度与转义问题）。 */
  input?: string;
  /**
   * 额外环境变量（GH_HOST / GITLAB_HOST 切自建实例，§6）；与父进程 env 合并注入，
   * 不整体替换（子进程还需要 PATH 等）。
   */
  env?: Record<string, string>;
  timeoutMs?: number;
}

export interface CliRunResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
}

export const DEFAULT_CLI_TIMEOUT_MS = 30_000;
export const DEFAULT_CLI_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

function limitOutput(text: string): string {
  return text.length > DEFAULT_CLI_MAX_OUTPUT_BYTES
    ? Buffer.from(text, "utf8").subarray(0, DEFAULT_CLI_MAX_OUTPUT_BYTES).toString("utf8")
    : text;
}

export function runCli(binaryPath: string, options: CliRunOptions): Promise<CliRunResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_CLI_TIMEOUT_MS;
  return new Promise((resolvePromise) => {
    const child = spawn(binaryPath, options.args, {
      cwd: options.cwd,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      ...(options.env && Object.keys(options.env).length > 0
        ? { env: { ...process.env, ...options.env } }
        : {}),
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;

    const timer = setTimeout(() => {
      timedOut = true;
      // gh / glab 是常规前台命令；超时视为异常路径，直接终止。
      child.kill();
    }, timeoutMs);

    const finish = (exitCode: number | null) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolvePromise({
        stdout: limitOutput(stdout),
        stderr: limitOutput(stderr),
        exitCode,
        timedOut,
      });
    };

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.once("error", () => {
      finish(null);
    });
    child.once("close", (code) => {
      finish(code);
    });

    if (options.input !== undefined) {
      child.stdin.end(options.input, "utf8");
    } else {
      child.stdin.end();
    }
  });
}

/** CLI 不在 PATH 时返回 null，由调用方产出明确的降级原因（D1 禁止静默失败）。 */
export async function resolveCliBinary(name: string): Promise<string | null> {
  const probe = await runCli(name, {
    cwd: process.cwd(),
    args: ["--version"],
    timeoutMs: 5_000,
  });
  return probe.exitCode === 0 && !probe.timedOut ? name : null;
}

/** 解析 CLI 的 JSON 输出；输出异常时抛错并带上 stderr 摘要。 */
export function parseCliJson<T>(result: CliRunResult, commandLabel: string): T {
  if (result.exitCode !== 0 || result.timedOut) {
    throw new Error(
      `${commandLabel} failed (exit=${result.exitCode}${result.timedOut ? ", timed out" : ""}): ${
        result.stderr.slice(0, 400) || "no stderr"
      }`,
    );
  }
  try {
    return JSON.parse(result.stdout) as T;
  } catch {
    throw new Error(`${commandLabel} returned invalid JSON output.`);
  }
}
