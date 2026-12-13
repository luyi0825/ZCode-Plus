/**
 * agent-bot 契约的统一出口。四个服务分别定义在各自的契约文件里：
 * 架构检查按 contract.ts 文件统计公开方法（上限 12），四个服务放在一起会超限。
 */
export * from "./registryContract.js";
export * from "./chatContract.js";
export * from "./groupContract.js";
export * from "./mailContract.js";
