import { Readable, Writable } from "node:stream";
import { AgentSideConnection, PROTOCOL_VERSION, ndJsonStream } from "@agentclientprotocol/sdk";

// 最小 ACP agent 夹具：把进程看到的 HOME/USERPROFILE 经 newSession 回传，
// 供 createAcpClient 在 dev 隔离 home 下还原真实 home 的回归断言。
const stream = ndJsonStream(
  Writable.toWeb(process.stdout),
  Readable.toWeb(process.stdin),
);

new AgentSideConnection(
  () => ({
    async initialize() {
      return {
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: { loadSession: true },
        agentInfo: { name: "home-env-agent", version: "0.0.0" },
      };
    },
    async newSession() {
      return { sessionId: `${process.env.HOME ?? ""}|${process.env.USERPROFILE ?? ""}` };
    },
    async authenticate() {},
    async prompt() {
      return { stopReason: "end_turn" };
    },
    async cancel() {},
  }),
  stream,
);