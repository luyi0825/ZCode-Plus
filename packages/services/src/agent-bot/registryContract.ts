import type {
  AgentBotBackendOption,
  AgentBotListItem,
  AgentBotRecord,
  AgentBotSaveInput,
  AgentBotSettings,
} from "@zcode/shared";
import { ServiceChannels } from "@zcode/shared";
import { createServiceDescriptor } from "#src/descriptors.js";

export interface IAgentBotRegistryService {
  list(): Promise<AgentBotListItem[]>;
  get(id: string): Promise<AgentBotRecord | null>;
  create(input: AgentBotSaveInput): Promise<AgentBotRecord>;
  update(id: string, input: Partial<AgentBotSaveInput>): Promise<AgentBotRecord>;
  /** deleteHome 为 true 时连同 bot home 目录一起删除；调用方负责先向用户确认。 */
  delete(id: string, options?: { deleteHome?: boolean }): Promise<void>;
  setEnabled(id: string, enabled: boolean): Promise<void>;
  /** bot home 目录，供「复制路径」等展示用途。 */
  getHomeDir(id: string): Promise<string>;
  /** content 是 SOUL.md 全文，homeDir 是 bot home 目录。 */
  readSoul(id: string): Promise<{ content: string; homeDir: string }>;
  writeSoul(id: string, content: string): Promise<void>;
  listBackendOptions(): Promise<AgentBotBackendOption[]>;
  /** dataDir 是 agent-bots 数据目录，只读展示用，不落盘。 */
  getSettings(): Promise<AgentBotSettings & { dataDir: string }>;
  updateSettings(input: Partial<AgentBotSettings>): Promise<AgentBotSettings>;
}
export const IAgentBotRegistryService = createServiceDescriptor<IAgentBotRegistryService>(
  ServiceChannels.AgentBotRegistry,
);
