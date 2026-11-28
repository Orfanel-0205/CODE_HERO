// A pretend Groq server for tests: the generic fake OpenAI-compatible server (fake-openai.js, M1 Step 1) with
// Groq's details: the /openai/v1 path, Groq's model names and Groq's usage field (x_groq).
// Set fake.respond for the answer, fake.fail to simulate problems
// ({ status: 429, retryAfter: "30" }, { status: 401 }, { status: 500 }, { hang: true }); see fake-openai.js.

import { startFakeOpenAI, FAKE_KEY } from "./fake-openai.js";

export { FAKE_KEY };

export function startFakeGroq({ models = ["openai/gpt-oss-120b", "openai/gpt-oss-20b"] } = {}) {
  return startFakeOpenAI({ basePath: "/openai/v1", models, usageField: "x_groq" });
}
