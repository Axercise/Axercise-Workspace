import { AI_PROVIDER_IDS, AI_PROVIDERS } from "../../bin/ai-providers.mjs";
import type { AgentId, ModelOption } from "./types";
export { AI_PROVIDER_IDS, AI_PROVIDERS };
export type AIProviderId = typeof AI_PROVIDER_IDS[number];
export type AIProviderConnection = {
  id: string; label: string; configured: boolean; keyConfigured: boolean; baseUrl: string; model: string;
  accounts: { agent: AgentId; configured: boolean }[];
  updatedAt?: number;
};
export type AISettings = { providers: AIProviderConnection[]; defaultProvider: string; defaultModel: string };
export type AIModelCatalog = { models: ModelOption[]; errors: { provider: string; message: string }[] };
