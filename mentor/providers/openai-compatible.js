// The generic adapter for any provider that speaks the OpenAI chat API (M1 Step 1). Groq is one preset of it
// (providers/groq.js). Another free provider can be added later as a preset, without changing core.js.
//
// Safety rules (each has a test in tests/openai-compatible.test.js):
//   - The key is given by the caller and lives only inside the client's closure: never in process.env, a log, an
//     error message or the window. Error text from the provider is redacted ("[key hidden]") before it leaves.
//   - Hidden thinking (reasoning deltas, and <think>…</think> even when the tags arrive cut into pieces) is never
//     part of the answer.
//   - Every failure is a CloudError with a reason, so the caller can fall back. Stop stays an AbortError.
// It does NOT decide who may receive what. That's the router's job (privacy classes, M1 Step 3).

import fs from "node:fs";
import { parseEnv } from "node:util";

import { redactSecrets } from "../privacy.js";
import { CloudError } from "./errors.js";

/** Reads one key (by its name, like GROQ_API_KEY) from a .env file. null when there's no file, no key, or the example placeholder. */
export function readKey(file, name) {
  if (!file || !name) return null;
  try {
    const key = parseEnv(fs.readFileSync(file, "utf8"))[name]?.trim();
    return key && !/your-key/i.test(key) ? key : null;
  } catch {
    return null;
  }
}

/** Limits arrive as response headers. Durations look like "2m59.56s" or "7.66s" (or plain seconds). */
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

/** The OpenAI-style x-ratelimit-* headers (Groq sends these too). Missing headers are null. */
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

/**
 * Some models write hidden thinking as <think>…</think> inside the answer. The tags can arrive cut into pieces
 * ("<thi" + "nk>"), so a piece that ENDS with the start of a tag is held back until the next piece arrives.
 * (Before M1 Step 1, split tags weren't recognized and the thinking leaked into the answer.)
 */
export function createThinkFilter({ onVisible, onThinking }) {
  const OPEN = "<think>";
  const CLOSE = "</think>";
  let inThink = false;
  let held = "";
  const partialTagAtEnd = (text, tag) => {
    for (let n = Math.min(tag.length - 1, text.length); n > 0; n--) if (tag.startsWith(text.slice(-n))) return n;
    return 0;
  };
  return {
    push(piece) {
      let rest = held + piece;
      held = "";
      while (rest) {
        if (inThink) {
          onThinking?.();
          const end = rest.indexOf(CLOSE);
          if (end === -1) {
            const keep = partialTagAtEnd(rest, CLOSE);
            held = keep ? rest.slice(-keep) : "";
            return;
          }
          inThink = false;
          rest = rest.slice(end + CLOSE.length);
        } else {
          const start = rest.indexOf(OPEN);
          if (start === -1) {
            const keep = partialTagAtEnd(rest, OPEN);
            const visible = keep ? rest.slice(0, -keep) : rest;
            held = keep ? rest.slice(-keep) : "";
            if (visible) onVisible(visible);
            return;
          }
          if (start > 0) onVisible(rest.slice(0, start));
          inThink = true;
          rest = rest.slice(start + OPEN.length);
        }
      }
    },
    /** The stream ended: text held back because it looked like the start of a tag was just text after all. */
    end() {
      if (held && !inThink) onVisible(held);
      held = "";
    },
  };
}

/**
 * Creates a client for one OpenAI-compatible provider. Options:
 *   id, label         "groq", "Groq" (label is used in messages)
 *   baseUrl, apiKey   where to send requests, and the key (kept inside this closure)
 *   answerLengthParam the request field that limits the answer's length: "max_tokens" (most providers)
 *                     or "max_completion_tokens" (Groq)
 *   reasoningEffort   (model, effort) => value | undefined: which models accept reasoning_effort
 *   usageOf           (streamEvent) => usage | undefined: where the provider reports token counts
 *   privacy           its privacy class ("no-training", "may-train"; default "unknown" = never used, M1 Step 3)
 * chat() streams the answer like ai.chat() does and throws CloudError when the provider can't help.
 */
export function createOpenAICompatible({
  id, label = id, baseUrl, apiKey, fetchImpl = fetch,
  answerLengthParam = "max_tokens", reasoningEffort = () => undefined, usageOf = (json) => json.usage, privacy = "unknown",
} = {}) {
  if (!id || !baseUrl) throw new Error("A provider needs an id and a baseUrl");
  if (!apiKey) throw new Error(`No ${label} key`);
  const hide = (text) => redactSecrets(String(text ?? "").split(apiKey).join("[key hidden]")).text;
  const headers = { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` };
  const fail = (message, details) => new CloudError(message, { ...details, provider: id });

  async function request(endpoint, init, signal) {
    try {
      return await fetchImpl(`${baseUrl}${endpoint}`, { ...init, headers, signal });
    } catch (err) {
      if (signal?.reason?.name === "TimeoutError") throw fail("timed out", { reason: "timeout" });
      if (err?.name === "AbortError") throw err; // you pressed Stop
      throw fail(hide(err?.cause?.code ?? err?.message), { reason: "network" });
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
    if (res.status === 401 || res.status === 403) return fail(message, { reason: "auth", status: res.status });
    // M1 Step 4: the provider wants payment. Never retried; the caller switches the provider off ($0 budget).
    if (res.status === 402) return fail(message, { reason: "payment-required", status: 402 });
    if (res.status === 429) return fail(message, { reason: "rate-limit", status: 429, retryAfterSeconds: retryAfter });
    if (res.status === 413 || /request too large|reduce your message size/i.test(message)) return fail(message, { reason: "too-large", status: res.status });
    if (res.status >= 500) return fail(message, { reason: "server", status: res.status });
    return fail(message, { reason: "bad-request", status: res.status });
  }

  return {
    provider: id,
    label,
    privacy,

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
    async chat({ model, messages, maxTokens = 2048, temperature = 0.3, reasoningEffort: effortWanted, signal, timeoutMs = 60000, onToken, onThinking, onLimits }) {
      const timeout = AbortSignal.timeout(timeoutMs);
      const both = signal ? AbortSignal.any([signal, timeout]) : timeout;
      const body = { model, messages, stream: true, temperature, [answerLengthParam]: maxTokens };
      const effort = reasoningEffort(model, effortWanted);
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
      const think = createThinkFilter({
        onVisible: (visible) => {
          text += visible;
          onToken?.(visible);
        },
        onThinking,
      });
      const handleLine = (line) => {
        const data = line.startsWith("data:") ? line.slice(5).trim() : "";
        if (!data || data === "[DONE]") return;
        const json = JSON.parse(data);
        if (json.error) throw fail(hide(json.error.message ?? "stream error"), { reason: "server" });
        const delta = json.choices?.[0]?.delta ?? {};
        if (delta.reasoning) onThinking?.();
        if (delta.content) think.push(delta.content);
        usage = usageOf(json) ?? usage;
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
        think.end();
      } catch (err) {
        if (err instanceof CloudError) throw err;
        if (timeout.aborted && !signal?.aborted) throw fail("timed out", { reason: "timeout" });
        if (err?.name === "AbortError") throw err;
        throw fail(hide(err?.message), { reason: "network" });
      }
      return {
        text,
        limits,
        // M1 Step 5: a count the provider didn't send is null ("not reported"), never an invented 0.
        usage: usage ? { promptTokens: usage.prompt_tokens ?? null, completionTokens: usage.completion_tokens ?? null } : null,
      };
    },
  };
}
