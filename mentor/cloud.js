// The cloud brain: Groq's free plan (https://console.groq.com). Optional.
// It's used only when mentor/.env has a line  GROQ_API_KEY=...  and Ollama stays the backup.
//
// Safety rules (each has a test):
//   - The key is read from .env into this module only. It's never put in process.env, so code that
//     Kiritan runs (your lesson files, tests) can't see it, and it's never written to a log or the window.
//   - Screen text never comes here: core.js keeps "screenshot" and "watch" jobs on your laptop.
//   - Any failure (no internet, the free limit, a wrong key) is a CloudError, and core.js answers
//     with the local model instead. Nothing is lost.

import fs from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";

import { redactSecrets } from "./privacy.js";

export const DEFAULT_ENV_FILE = path.join(import.meta.dirname, ".env");
export const GROQ_URL = "https://api.groq.com/openai/v1";

/** Reads GROQ_API_KEY from a .env file. Returns null when there's no file or no key. */
export function readApiKey(file) {
  if (!file) return null;
  try {
    const key = parseEnv(fs.readFileSync(file, "utf8")).GROQ_API_KEY?.trim();
    return key && !/your-key/i.test(key) ? key : null;
  } catch {
    return null;
  }
}

/** A cloud problem that means "use the local model instead". reason says why. */
export class CloudError extends Error {
  constructor(message, { reason, status = null, retryAfterSeconds = null } = {}) {
    super(message);
    this.name = "CloudError";
    this.reason = reason;           // "auth" | "rate-limit" | "too-large" | "bad-request" | "server" | "network" | "timeout"
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** Short words for the window: why Groq didn't answer. */
export function describeCloudError(err) {
  switch (err?.reason) {
    case "auth": return "the Groq key in mentor/.env isn't valid";
    case "rate-limit": return `Groq's free limit is reached${err.retryAfterSeconds ? ` (back in about ${formatWait(err.retryAfterSeconds)})` : ""}`;
    case "too-large": return "the request was too big for Groq's free plan";
    case "network": return "Groq can't be reached (no internet?)";
    case "timeout": return "Groq took too long to answer";
    case "server": return "Groq had a problem on its side";
    default: return `Groq refused the request (${err?.message ?? "unknown error"})`;
  }
}

function formatWait(seconds) {
  if (seconds < 90) return `${Math.max(1, Math.round(seconds))} s`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} min`;
  return `${Math.round(seconds / 3600)} h`;
}

/** Groq's limits arrive as response headers. Durations look like "2m59.56s" or "7.66s". */
export function parseDuration(text) {
  if (!text) return null;
  let seconds = 0;
  let matched = false;
  for (const [, n, unit] of String(text).matchAll(/([\d.]+)(ms|h|m|s)/g)) {
    matched = true;
    seconds += Number(n) * { ms: 0.001, s: 1, m: 60, h: 3600 }[unit];
  }
  return matched ? seconds : (Number.isFinite(Number(text)) ? Number(text) : null);
}

export function readRateLimits(headers) {
  const num = (name) => (headers.get(name) == null ? null : Number(headers.get(name)));
  return {
    requestsPerDay: num("x-ratelimit-limit-requests"),
    requestsLeftToday: num("x-ratelimit-remaining-requests"),
    tokensPerMinute: num("x-ratelimit-limit-tokens"),
    tokensLeftThisMinute: num("x-ratelimit-remaining-tokens"),
    requestsResetSeconds: parseDuration(headers.get("x-ratelimit-reset-requests")),
    tokensResetSeconds: parseDuration(headers.get("x-ratelimit-reset-tokens")),
  };
}

/** Reasoning models need room to think before they answer, so they get a bigger token budget. */
export function cloudMaxTokens(localMaxTokens, { engineering = false } = {}) {
  const floor = engineering ? 4096 : 2048;
  return Math.max(floor, (localMaxTokens ?? 500) * 2);
}

/**
 * Groq's free plan has a tokens-per-minute limit (8,000 on gpt-oss, measured 2026-11-13), and a request
 * whose question + answer room is bigger than that can be refused. This shrinks the answer room to fit,
 * but never below 1,024 (a reasoning model needs room to think AND answer).
 */
export function fitMaxTokens(messages, maxTokens, tokensPerMinute) {
  if (!tokensPerMinute) return maxTokens;
  const promptEstimate = Math.ceil(JSON.stringify(messages ?? []).length / 3.5); // ~3.5 characters per token
  const room = Math.floor(tokensPerMinute * 0.95) - promptEstimate;
  return Math.max(1024, Math.min(maxTokens, room));
}

/** gpt-oss models accept a reasoning effort: low is fast, high thinks longer. */
export function reasoningFor(model, effort) {
  return /gpt-oss/i.test(model) && effort ? effort : undefined;
}

/**
 * Creates a Groq client. The key lives only inside this closure.
 * chat() streams the answer like ai.chat() does, and throws CloudError when Groq can't help.
 */
export function createGroq({ apiKey, url = GROQ_URL, fetchImpl = fetch } = {}) {
  if (!apiKey) throw new Error("No Groq key");
  // Provider error text can echo secrets (the key, or a key pasted into a question): hide them before
  // the text reaches the window or a log (M0 Step 2).
  const hide = (text) => redactSecrets(String(text ?? "").split(apiKey).join("[key hidden]")).text;
  const headers = { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` };

  async function request(endpoint, init, signal) {
    try {
      return await fetchImpl(`${url}${endpoint}`, { ...init, headers, signal });
    } catch (err) {
      if (signal?.reason?.name === "TimeoutError") throw new CloudError("timed out", { reason: "timeout" });
      if (err?.name === "AbortError") throw err; // you pressed Stop
      throw new CloudError(hide(err?.cause?.code ?? err?.message), { reason: "network" });
    }
  }

  async function failure(res) {
    let message = `HTTP ${res.status}`;
    try {
      const text = await res.text();
      message = JSON.parse(text).error?.message ?? text ?? message;
    } catch { /* keep the status */ }
    message = hide(message).slice(0, 300);
    const retryAfter = parseDuration(res.headers.get("retry-after"));
    if (res.status === 401 || res.status === 403) return new CloudError(message, { reason: "auth", status: res.status });
    if (res.status === 429) return new CloudError(message, { reason: "rate-limit", status: 429, retryAfterSeconds: retryAfter });
    if (res.status === 413 || /request too large|reduce your message size/i.test(message)) return new CloudError(message, { reason: "too-large", status: res.status });
    if (res.status >= 500) return new CloudError(message, { reason: "server", status: res.status });
    return new CloudError(message, { reason: "bad-request", status: res.status });
  }

  return {
    provider: "groq",

    async listModels({ signal } = {}) {
      const res = await request("/models", { method: "GET" }, signal);
      if (!res.ok) throw await failure(res);
      return (await res.json()).data.map((m) => m.id);
    },

    /**
     * Streams an answer. Returns { text, usage, limits }.
     * onToken(piece) gets the visible answer; onThinking() runs while a reasoning model thinks
     * (its thinking is never shown or saved).
     */
    async chat({ model, messages, maxTokens = 2048, temperature = 0.3, reasoningEffort, signal, timeoutMs = 60000, onToken, onThinking, onLimits }) {
      const timeout = AbortSignal.timeout(timeoutMs);
      const both = signal ? AbortSignal.any([signal, timeout]) : timeout;
      const body = { model, messages, stream: true, temperature, max_completion_tokens: maxTokens };
      const effort = reasoningFor(model, reasoningEffort);
      if (effort) body.reasoning_effort = effort;

      let res = await request("/chat/completions", { method: "POST", body: JSON.stringify(body) }, both);
      if (!res.ok && res.status === 400 && body.reasoning_effort) {
        // An older model may not know reasoning_effort: try once without it.
        delete body.reasoning_effort;
        res = await request("/chat/completions", { method: "POST", body: JSON.stringify(body) }, both);
      }
      const limits = readRateLimits(res.headers);
      onLimits?.(limits);
      if (!res.ok) throw await failure(res);

      // Server-sent events: lines like  data: {...}  and finally  data: [DONE]
      let text = "";
      let usage = null;
      let inThink = false; // some models write <think>...</think> before the answer
      const emit = (piece) => {
        let rest = piece;
        while (rest) {
          if (inThink) {
            const end = rest.indexOf("</think>");
            onThinking?.();
            if (end === -1) return;
            inThink = false;
            rest = rest.slice(end + 8);
          } else {
            const start = rest.indexOf("<think>");
            const visible = start === -1 ? rest : rest.slice(0, start);
            if (visible) {
              text += visible;
              onToken?.(visible);
            }
            if (start === -1) return;
            inThink = true;
            rest = rest.slice(start + 7);
          }
        }
      };
      const handleLine = (line) => {
        const data = line.startsWith("data:") ? line.slice(5).trim() : "";
        if (!data || data === "[DONE]") return;
        const json = JSON.parse(data);
        if (json.error) throw new CloudError(hide(json.error.message ?? "stream error"), { reason: "server" });
        const delta = json.choices?.[0]?.delta ?? {};
        if (delta.reasoning) onThinking?.();
        if (delta.content) emit(delta.content);
        usage = json.x_groq?.usage ?? json.usage ?? usage;
      };
      const decoder = new TextDecoder();
      let buffer = "";
      try {
        for await (const chunk of res.body) {
          buffer += decoder.decode(chunk, { stream: true });
          let newline;
          while ((newline = buffer.indexOf("\n")) !== -1) {
            handleLine(buffer.slice(0, newline).trim());
            buffer = buffer.slice(newline + 1);
          }
        }
        handleLine((buffer + decoder.decode()).trim());
      } catch (err) {
        if (err instanceof CloudError) throw err;
        if (timeout.aborted && !signal?.aborted) throw new CloudError("timed out", { reason: "timeout" });
        if (err?.name === "AbortError") throw err;
        throw new CloudError(hide(err?.message), { reason: "network" });
      }
      return {
        text,
        limits,
        usage: usage ? { promptTokens: usage.prompt_tokens ?? 0, completionTokens: usage.completion_tokens ?? 0 } : null,
      };
    },
  };
}
