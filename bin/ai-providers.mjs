// Shared, public provider metadata. Credentials never belong in this module.
export const AI_PROVIDER_IDS = /** @type {const} */ (["openai-codex", "openrouter", "gemini", "anthropic", "xai", "xai-oauth", "alibaba", "openai-api", "deepseek", "custom:axercise"]);
export const NATIVE_AUTH_PROVIDERS = /** @type {const} */ (["openai-codex", "anthropic", "xai-oauth"]);
export const QWEN_ENDPOINTS = ["https://dashscope-intl.aliyuncs.com/compatible-mode/v1", "https://dashscope.aliyuncs.com/compatible-mode/v1", "https://dashscope-us.aliyuncs.com/compatible-mode/v1"];
export const AI_PROVIDERS = [
  { id: "openai-codex", label: "ChatGPT / Codex", kind: "oauth", style: "hermes", env: "", baseUrl: "", keysUrl: "", nativeAuth: "openai-codex" },
  { id: "openrouter", label: "OpenRouter", kind: "api-key", style: "openai", env: "OPENROUTER_API_KEY", baseUrl: "https://openrouter.ai/api/v1", keysUrl: "https://openrouter.ai/settings/keys", nativeAuth: "" },
  { id: "gemini", label: "Google Gemini", kind: "api-key", style: "gemini", env: "GOOGLE_API_KEY", baseUrl: "https://generativelanguage.googleapis.com/v1beta", keysUrl: "https://aistudio.google.com/apikey", nativeAuth: "" },
  { id: "anthropic", label: "Anthropic / Claude", kind: "api-key", style: "anthropic", env: "ANTHROPIC_API_KEY", baseUrl: "https://api.anthropic.com/v1", keysUrl: "https://platform.claude.com/settings/keys", nativeAuth: "anthropic" },
  { id: "xai", label: "xAI / Grok · API", kind: "api-key", style: "openai", env: "XAI_API_KEY", baseUrl: "https://api.x.ai/v1", keysUrl: "https://console.x.ai/", nativeAuth: "" },
  { id: "xai-oauth", label: "xAI / Grok · บัญชี", kind: "oauth", style: "hermes", env: "", baseUrl: "", keysUrl: "", nativeAuth: "xai-oauth" },
  { id: "alibaba", label: "Qwen / Alibaba Cloud", kind: "api-key", style: "openai", env: "DASHSCOPE_API_KEY", baseUrl: QWEN_ENDPOINTS[0], keysUrl: "https://modelstudio.console.alibabacloud.com/", nativeAuth: "" },
  { id: "openai-api", label: "OpenAI · API Key", kind: "api-key", style: "openai", env: "OPENAI_API_KEY", baseUrl: "https://api.openai.com/v1", keysUrl: "https://platform.openai.com/api-keys", nativeAuth: "" },
  { id: "deepseek", label: "DeepSeek", kind: "api-key", style: "openai", env: "DEEPSEEK_API_KEY", baseUrl: "https://api.deepseek.com/v1", keysUrl: "https://platform.deepseek.com/api_keys", nativeAuth: "" },
  { id: "custom:axercise", label: "Custom / OpenAI-compatible", kind: "custom", style: "openai", env: "", baseUrl: "", keysUrl: "", nativeAuth: "" },
];
export const providerDefinition = id => AI_PROVIDERS.find(provider => provider.id === id);
export const providerKey = (config, id) => String(id === "openrouter" ? config.openrouterKey || "" : config.aiProviders?.[id]?.apiKey || "");
export const providerBaseUrl = (config, id) => String(config.aiProviders?.[id]?.baseUrl || providerDefinition(id)?.baseUrl || "");
export function providerEnvironment(config) {
  /** @type {Record<string, string>} */
  const env = {};
  for (const provider of AI_PROVIDERS) {
    const key = providerKey(config, provider.id);
    if (provider.env && key) env[provider.env] = key;
  }
  if (config.aiProviders?.alibaba?.baseUrl) env.DASHSCOPE_BASE_URL = config.aiProviders.alibaba.baseUrl;
  return env;
}
// Prevent a parent shell's credentials/endpoints from taking precedence over
// this machine's explicitly configured Workspace connections.
export const MANAGED_AI_ENV = new Set([
  ...AI_PROVIDERS.map(provider => provider.env).filter(Boolean), "GEMINI_API_KEY", "ANTHROPIC_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN",
  "OPENAI_BASE_URL", "OPENROUTER_BASE_URL", "GEMINI_BASE_URL", "ANTHROPIC_BASE_URL", "XAI_BASE_URL", "DASHSCOPE_BASE_URL", "DEEPSEEK_BASE_URL",
]);
