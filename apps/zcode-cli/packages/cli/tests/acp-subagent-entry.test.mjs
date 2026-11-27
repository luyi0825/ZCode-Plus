import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { promisify } from "node:util";
import { build } from "esbuild";
import {
  createZodDedupePlugin,
  readZodBuildVersion,
  resolveBuildAliases,
  resolveBuildExternal,
} from "../scripts/build.mjs";

const execFileAsync = promisify(execFile);
const cliRoot = resolve(import.meta.dirname, "..");
const forbiddenEvaluation = "AGENT_ENTRY_EVALUATED";

test("ACP subagent MCP command exits before Agent/bootstrap initialization", async () => {
  const directory = await mkdtemp(join(tmpdir(), "zcode-acp-subagent-entry-"));
  const outfile = join(directory, "zcode.cjs");
  const blockedModules = new Set([
    resolve(cliRoot, "src/run.ts"),
    resolve(cliRoot, "src/provider-runtime-env.ts"),
    resolve(cliRoot, "../core/dist/runtime.js"),
    resolve(cliRoot, "../bootstrap/dist/index.js"),
    resolve(cliRoot, "../../../../packages/shared/src/index.ts"),
  ]);

  try {
    await build({
      alias: resolveBuildAliases(),
      bundle: true,
      entryPoints: [join(cliRoot, "src/main.ts")],
      external: resolveBuildExternal(),
      format: "cjs",
      keepNames: true,
      minify: false,
      metafile: true,
      outfile,
      write: true,
      logLevel: "silent",
      platform: "node",
      target: "node22",
      plugins: [
        createZodDedupePlugin({ expectedV4Version: await readZodBuildVersion() }),
        {
          name: "reject-agent-initialization",
          setup(builder) {
            builder.onLoad({ filter: /\.[jt]s$/ }, async ({ path }) => {
              if (!blockedModules.has(path)) return undefined;
              return {
                contents: `throw new Error(${JSON.stringify(forbiddenEvaluation)});\n${await readFile(path, "utf8")}`,
                loader: path.endsWith(".ts") ? "ts" : "js",
              };
            });
          },
        },
      ],
    });
    await access(outfile);

    await assert.rejects(
      execFileAsync(process.execPath, [outfile, "acp-subagent-mcp"], {
        env: { ...process.env, NODE_ENV: "untrusted" },
        timeout: 10_000,
      }),
      (error) =>
        error.code === 1 &&
        error.stderr.includes("ACP subagent MCP broker configuration is missing") &&
        !error.stderr.includes(forbiddenEvaluation),
    );

    const token = "a".repeat(64);
    const sessionId = "sess_acp_mcp_entry";
    const socketPath =
      process.platform === "win32"
        ? `\\\\.\\pipe\\zcode-acp-mcp-entry-${randomUUID()}`
        : join(tmpdir(), `zcode-acp-mcp-entry-${randomUUID()}.sock`);
    const broker = createServer((socket) => {
      let buffer = "";
      socket.on("data", (chunk) => {
        buffer += chunk.toString("utf8");
        const newline = buffer.indexOf("\n");
        if (newline < 0) return;
        const request = JSON.parse(buffer.slice(0, newline));
        const authorized = request.token === token && request.sessionId === sessionId;
        const response = !authorized
          ? { id: request.id, ok: false, error: "unauthorized" }
          : request.op === "list"
            ? {
                id: request.id,
                ok: true,
                agents: [{ name: "claude-reviewer", description: "Review" }],
              }
            : { id: request.id, ok: true, report: "CR报告✓" };
        const raw = Buffer.from(`${JSON.stringify(response)}\n`);
        const marker = raw.indexOf(Buffer.from("报"));
        if (marker >= 0) {
          socket.write(raw.subarray(0, marker + 1));
          setTimeout(() => socket.end(raw.subarray(marker + 1)), 5);
        } else {
          socket.end(raw);
        }
      });
    });
    await new Promise((resolveListen, reject) => {
      broker.once("error", reject);
      broker.listen(socketPath, resolveListen);
    });

    let child;
    try {
      child = spawn(process.execPath, [outfile, "acp-subagent-mcp"], {
        env: {
          ...process.env,
          NODE_ENV: "untrusted",
          ZCODE_ACP_SUBAGENT_MCP_SOCKET: socketPath,
          ZCODE_ACP_SUBAGENT_MCP_TOKEN: token,
          ZCODE_ACP_SUBAGENT_MCP_SESSION: sessionId,
        },
        stdio: ["pipe", "pipe", "pipe"],
      });
      const stderr = [];
      child.stderr.on("data", (chunk) => stderr.push(chunk.toString()));
      const lines = createInterface({ input: child.stdout });
      const iterator = lines[Symbol.asyncIterator]();
      const rpc = async (method, params, id) => {
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
        const next = await iterator.next();
        if (next.done) throw new Error(`MCP host exited: ${stderr.join("")}`);
        return JSON.parse(next.value);
      };

      const initialized = await rpc(
        "initialize",
        {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "acp-entry-test", version: "1.0.0" },
        },
        1,
      );
      assert.ok(initialized.result, JSON.stringify(initialized));
      assert.equal(initialized.result.serverInfo.name, "zcode_subagents");
      child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
      );

      const listed = await rpc("tools/list", {}, 2);
      assert.deepEqual(
        listed.result.tools.map((tool) => tool.name),
        ["list_subagents", "run_subagent"],
      );
      const listResult = await rpc("tools/call", { name: "list_subagents", arguments: {} }, 3);
      assert.match(listResult.result.content[0].text, /claude-reviewer/);
      const runResult = await rpc(
        "tools/call",
        { name: "run_subagent", arguments: { agent_type: "claude-reviewer", prompt: "Review" } },
        4,
      );
      assert.equal(runResult.result.content[0].text, "CR报告✓");
      assert.equal(stderr.join(""), "");
    } finally {
      if (child && child.exitCode === null) {
        child.kill("SIGTERM");
        await once(child, "exit");
      }
      await new Promise((resolveClose) => broker.close(resolveClose));
    }
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});
