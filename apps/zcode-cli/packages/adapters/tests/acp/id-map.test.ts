import { describe, expect, it } from "vitest";
import { createAcpSessionIdMap } from "../../src/acp/id-map.js";

describe("createAcpSessionIdMap", () => {
  it("双向查询与解绑", () => {
    const map = createAcpSessionIdMap();
    map.set("z-1", "a-1");
    expect(map.getAcpSessionId("z-1")).toBe("a-1");
    expect(map.getZcodeSessionId("a-1")).toBe("z-1");
    expect(map.size).toBe(1);
    map.delete("z-1");
    expect(map.getAcpSessionId("z-1")).toBeUndefined();
    expect(map.getZcodeSessionId("a-1")).toBeUndefined();
    expect(map.size).toBe(0);
  });

  it("重复绑定覆盖旧映射且不残留反向键", () => {
    const map = createAcpSessionIdMap();
    map.set("z-1", "a-1");
    map.set("z-1", "a-2");
    expect(map.getAcpSessionId("z-1")).toBe("a-2");
    expect(map.getZcodeSessionId("a-1")).toBeUndefined();
    expect(map.getZcodeSessionId("a-2")).toBe("z-1");
    expect(map.size).toBe(1);
  });

  it("实例间隔离（同 workspace 多会话不串话）", () => {
    const first = createAcpSessionIdMap();
    const second = createAcpSessionIdMap();
    first.set("z-1", "a-1");
    second.set("z-1", "a-other");
    expect(first.getZcodeSessionId("a-1")).toBe("z-1");
    expect(second.getZcodeSessionId("a-1")).toBeUndefined();
    expect(second.getAcpSessionId("z-1")).toBe("a-other");
  });

  it("解绑不存在的键是无操作", () => {
    const map = createAcpSessionIdMap();
    map.delete("missing");
    expect(map.size).toBe(0);
  });
});