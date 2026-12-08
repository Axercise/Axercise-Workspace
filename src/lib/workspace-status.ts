import type { AgentId, PublicSettings } from "./types";

export const FAST_STATUS_POLL_MS = 1200;
export const SECONDARY_STATUS_POLL_MS = 3500;

export type AgentReadySnapshot = {
  id: AgentId;
  ready: boolean;
};

export function hasConfiguredAiProvider(settings?: PublicSettings): boolean {
  if (!settings) return false;
  if (settings.openrouterConfigured) return true;
  return !!settings.aiProviders?.some(provider => provider.configured);
}

/**
 * Picks a lightweight /api/status poll cadence while local Hermes gateways are
 * still booting so the workspace flips to ready within ~1s instead of waiting
 * for the 30s full refresh interval. Returns null once all agents are ready
 * or when no AI provider is configured yet.
 */
export function statusPollIntervalMs(
  agents: AgentReadySnapshot[] | undefined,
  selectedAgent: AgentId,
  aiConfigured: boolean,
): number | null {
  if (!agents || agents.length === 0) return FAST_STATUS_POLL_MS;
  if (!aiConfigured) return null;
  const current = agents.find(agent => agent.id === selectedAgent);
  if (!current?.ready) return FAST_STATUS_POLL_MS;
  if (agents.some(agent => !agent.ready)) return SECONDARY_STATUS_POLL_MS;
  return null;
}
