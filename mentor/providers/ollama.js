// Ollama on this laptop as a provider (M1 Step 2): a thin wrapper around ai.js with the same shape as the cloud
// clients (provider, label, listModels, chat), so the router and core.js can treat every provider the same way.
// Nothing here leaves the laptop. The address is read on every call (url can be a function), so it always matches
// the current config.

import * as ai from "../ai.js";

export function createOllama({ url, client = ai } = {}) {
  const base = typeof url === "function" ? url : () => url;
  return {
    provider: "ollama",
    label: "Ollama",
    local: true,
    privacy: "local", // M1 Step 3: the only provider that may receive private code and screen text
    listModels: () => client.listModels(base()),
    show: (model) => client.show(base(), model),
    load: (model, keepAlive) => client.load(base(), model, keepAlive),
    unload: (model) => client.unload(base(), model),
    /** Same options as ai.chat (model, messages, keepAlive, contextSize, maxTokens, think, signal, onToken, ...). */
    chat: (options) => client.chat({ ...options, url: base() }),
  };
}
