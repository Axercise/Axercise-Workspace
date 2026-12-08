export const PRIMARY_AGENT = "hermes";
export const RETRY_BACKOFF_MS = [3000, 8000, 15000, 30000];
export const STABLE_UPTIME_MS = 60000;
export const SECONDARY_FALLBACK_DELAYS_MS = [6000, 9000];
export const SECONDARY_AFTER_READY_DELAYS_MS = [0, 1500];

/**
 * Computes progressive restart backoff for an unexpected process exit.
 * Resets the failure streak once a process has stayed healthy for STABLE_UPTIME_MS
 * so wake-from-sleep or transient DNS crashes recover in 3s instead of 30s.
 */
export function nextRetryDelayMs({ failures = 0, uptimeMs = 0 }) {
  const streak = uptimeMs >= STABLE_UPTIME_MS ? 0 : Math.max(0, Math.floor(failures));
  const nextFailures = streak + 1;
  const delayMs = RETRY_BACKOFF_MS[Math.min(nextFailures - 1, RETRY_BACKOFF_MS.length - 1)];
  return { delayMs, nextFailures };
}

/**
 * Staggers secondary Hermes gateways (secretary, developer) behind the primary
 * coordinator (hermes) so cold startup does not thrash Windows CPU/SSD with
 * three simultaneous Python + MCP boots. Secondary agents start immediately once
 * the primary reports /health 200 OK, or after a bounded fallback delay so they
 * never starve if the primary is slow or unavailable.
 */
export function secondaryStartWaitMs({
  agentId,
  secondaryIndex = 0,
  primaryEnabled = true,
  primaryReady = false,
  primaryReadyAt = 0,
  primaryStartedAt = 0,
  now = Date.now(),
}) {
  if (agentId === PRIMARY_AGENT || !primaryEnabled) return 0;
  const index = Math.max(0, secondaryIndex);
  if (primaryReady) {
    const afterReady = SECONDARY_AFTER_READY_DELAYS_MS[Math.min(index, SECONDARY_AFTER_READY_DELAYS_MS.length - 1)];
    const target = (primaryReadyAt || now) + afterReady;
    return Math.max(0, target - now);
  }
  const fallback = SECONDARY_FALLBACK_DELAYS_MS[Math.min(index, SECONDARY_FALLBACK_DELAYS_MS.length - 1)];
  if (!primaryStartedAt) return fallback;
  return Math.max(0, primaryStartedAt + fallback - now);
}

/**
 * Computes the Hermes runtime fingerprint used by daemon.mjs to decide whether
 * gateways must restart. UI-only preferences such as openrouter.freeOnly or
 * updatedAt timestamps must NOT restart running Hermes gateways.
 */
export function daemonConfigFingerprint(config) {
  const runtimeProviders = Object.entries(config?.aiProviders || {})
    .map(([id, entry]) => [
      id,
      entry?.apiKey || "",
      entry?.baseUrl || "",
      id === "custom:axercise" ? entry?.model || "" : "",
    ])
    .filter(([, apiKey, baseUrl, model]) => Boolean(apiKey || baseUrl || model))
    .sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify([
    config?.defaultProvider || "",
    config?.defaultModel || "",
    config?.openrouterKey || "",
    runtimeProviders,
    config?.discord || [],
    config?.hermesPath || "",
    config?.approvalMode || "",
  ]);
}
