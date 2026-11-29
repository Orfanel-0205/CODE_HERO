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
    /**
     * Same options as ai.chat (model, messages, keepAlive, contextSize, maxTokens, think, signal, onToken, ...), plus
     * (M1 Step 4) firstTokenMs: give up if nothing arrives in time (generous: the first model load takes ~90 s), and
     * idleMs: give up if the answer stops for that long. Stop (signal) still wins and stays an AbortError.
     */
    chat: (options) => chatWithTimeouts(client, base(), options),
  };
}

async function chatWithTimeouts(client, url, { firstTokenMs = 0, idleMs = 0, signal, onToken, onThinking, ...rest }) {
  if (!firstTokenMs && !idleMs) return client.chat({ ...rest, url, signal, onToken, onThinking });
  const controller = new AbortController();
  const both = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  let timer = null;
  let expired = null;
  const arm = (ms, why) => {
    clearTimeout(timer);
    if (!ms) return;
    timer = setTimeout(() => { expired = why; controller.abort(); }, ms);
    timer.unref?.();
  };
  arm(firstTokenMs, "first");
  const alive = () => arm(idleMs, "idle");
  try {
    return await client.chat({
      ...rest, url, signal: both,
      onToken: (piece) => { alive(); onToken?.(piece); },
      onThinking: () => { alive(); onThinking?.(); },
    });
  } catch (err) {
    if (expired && !signal?.aborted) {
      const seconds = Math.round((expired === "first" ? firstTokenMs : idleMs) / 1000);
      throw Object.assign(new Error(expired === "first"
        ? `Ollama didn't start answering within ${seconds} s (is the model still loading, or is the GPU busy?). Try again.`
        : `Ollama stopped answering for ${seconds} s, so I gave up on this answer. Try again.`), { code: "OLLAMA_TIMEOUT" });
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
