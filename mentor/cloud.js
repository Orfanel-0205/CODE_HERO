// The cloud brain: Groq's free plan (https://console.groq.com). Optional.
// It's used only when mentor/.env has a line  GROQ_API_KEY=...  and Ollama stays the backup.
//
// M1 Step 1: this file is now a thin compatibility layer. The client code moved to providers/:
//   providers/openai-compatible.js  the generic adapter for any OpenAI-compatible provider
//   providers/groq.js               Groq as one preset of it
//   providers/errors.js             CloudError and the window's short explanations
// core.js, the benchmark and the tests keep importing the same names from here.
//
// Safety rules (each has a test):
//   - The key is read from .env into the client only. It's never put in process.env, so code that
//     Kiritan runs (your lesson files, tests) can't see it, and it's never written to a log or the window.
//   - Screen text never comes here: core.js keeps "screenshot" and "watch" jobs on your laptop.
//   - Any failure (no internet, the free limit, a wrong key) is a CloudError, and core.js answers
//     with the local model instead. Nothing is lost.

import path from "node:path";

import { readKey, parseDuration, readRateLimits } from "./providers/openai-compatible.js";
import { CloudError, describeProviderError } from "./providers/errors.js";
import { GROQ, GROQ_URL, createGroq, reasoningFor } from "./providers/groq.js";

export { CloudError, parseDuration, readRateLimits, GROQ_URL, createGroq, reasoningFor };

export const DEFAULT_ENV_FILE = path.join(import.meta.dirname, ".env");

/** Reads GROQ_API_KEY from a .env file. Returns null when there's no file or no key. */
export function readApiKey(file) {
  return readKey(file, GROQ.keyEnv);
}

/** Short words for the window: why Groq didn't answer. */
export function describeCloudError(err) {
  return describeProviderError(err, GROQ.label);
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
