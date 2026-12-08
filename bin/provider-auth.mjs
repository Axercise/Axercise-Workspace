import fs from "node:fs";
import path from "node:path";
import { AI_PROVIDERS, providerDefinition, providerKey, providerBaseUrl } from "./ai-providers.mjs";

export function hasProviderAuth(home, provider) {
  if (!providerDefinition(provider)?.nativeAuth) return false;
  try {
    const auth = JSON.parse(fs.readFileSync(path.join(home, "auth.json"), "utf8"));
    const credentials = [...(Array.isArray(auth.credential_pool?.[provider]) ? auth.credential_pool[provider] : []), auth.providers?.[provider]].filter(Boolean);
    return credentials.some(entry => {
      // Hermes also persists environment API keys in its credential pool.
      // Those entries are not a signed-in account and must not keep an API
      // connection marked ready after its Workspace key has been removed.
      if (entry.auth_type === "api_key" || /^env:/.test(entry.source || "")) return false;
      return [entry.access_token, entry.refresh_token, entry.token].some(value => typeof value === "string" && !!value.trim());
    });
  } catch { return false; }
}
export function providerConfigured(config, provider, home) {
  const definition = providerDefinition(provider);
  if (!definition) return false;
  if (definition.kind === "custom") return !!providerBaseUrl(config, provider);
  return !!providerKey(config, provider) || (!!home && hasProviderAuth(home, provider));
}

export function publicProviderConnections(config, dataDirectory) {
  return AI_PROVIDERS.map(provider => {
    const accounts = ["hermes", "secretary", "developer"].map(agent => ({ agent, configured: hasProviderAuth(path.join(dataDirectory, "hermes", agent), provider.id) }));
    let baseUrl = providerBaseUrl(config, provider.id);
    try { const url = new URL(baseUrl); url.username = ""; url.password = ""; url.search = ""; url.hash = ""; baseUrl = url.href.replace(/\/$/, ""); } catch { baseUrl = ""; }
    const keyConfigured = !!providerKey(config, provider.id);
    const freeOnly = provider.id === "openrouter" ? !!config.aiProviders?.openrouter?.freeOnly : undefined;
    return { id: provider.id, label: provider.label, configured: keyConfigured || (provider.kind === "custom" && !!baseUrl) || accounts.some(account => account.configured), keyConfigured, baseUrl, model: String(config.aiProviders?.[provider.id]?.model || (config.defaultProvider === provider.id ? config.defaultModel : "")), ...(freeOnly !== undefined ? { freeOnly } : {}), updatedAt: config.aiProviders?.[provider.id]?.updatedAt || 0, accounts };
  });
}
