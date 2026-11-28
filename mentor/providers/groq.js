// Groq's free plan (https://console.groq.com) as a preset of the generic OpenAI-compatible adapter (M1 Step 1).
// Same requests and answers as the Phase 4.5 client: the /openai/v1 API, max_completion_tokens, reasoning_effort
// for gpt-oss models, and token counts in Groq's x_groq field.

import { createOpenAICompatible } from "./openai-compatible.js";

export const GROQ_URL = "https://api.groq.com/openai/v1";

/** gpt-oss models accept a reasoning effort: low is fast, high thinks longer. */
export function reasoningFor(model, effort) {
  return /gpt-oss/i.test(model) && effort ? effort : undefined;
}

export const GROQ = {
  id: "groq",
  label: "Groq",
  baseUrl: GROQ_URL,
  keyEnv: "GROQ_API_KEY",            // the line in mentor/.env
  // M1 Step 3: Groq's docs say it doesn't train on API data, but it may keep it up to 30 days (unless Zero Data
  // Retention is on), and its own pages describe retention inconsistently. So: "no-training", never "local".
  privacy: "no-training",
  answerLengthParam: "max_completion_tokens",
  reasoningEffort: reasoningFor,
  usageOf: (json) => json.x_groq?.usage ?? json.usage,
};

/** A Groq client. The key lives only inside it (see openai-compatible.js). */
export function createGroq({ apiKey, url = GROQ_URL, fetchImpl } = {}) {
  if (!apiKey) throw new Error("No Groq key");
  return createOpenAICompatible({ ...GROQ, baseUrl: url, apiKey, fetchImpl });
}
