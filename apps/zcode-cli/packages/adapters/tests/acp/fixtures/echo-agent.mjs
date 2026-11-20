import { Readable, Writable } from "node:stream";
import { AgentSideConnection, PROTOCOL_VERSION, ndJsonStream } from "@agentclientprotocol/sdk";

// 最小 ACP agent 夹具：回显 prompt 文本，供 createAcpClient 的 spawn 链路回归。
const stream = ndJsonStream(
  Writable.toWeb(process.stdout),
  Readable.toWeb(process.stdin),
);

new AgentSideConnection(
  (conn) => ({
    async initialize() {
      return {
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: { loadSession: true },
        agentInfo: { name: "echo-agent", version: "0.0.0" },
      };
    },
    async newSession() {
      return { sessionId: "acp-echo-1" };
    },
    async authenticate() {},
    async prompt(params) {
      const text = params.prompt
        .map((block) => (block.type === "text" ? block.text : ""))
        .join("");
      await conn.sessionUpdate({
        sessionId: params.sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: `echo:${text}` },
        },
      });
      return { stopReason: "end_turn" };
    },
    async cancel() {},
  }),
  stream,
);