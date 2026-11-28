// Which AI providers Kiritan can use right now (M1 Step 2).
//   - local: Ollama on this laptop, always present (core.js checks at start whether it's running).
//   - cloud: at most one provider, from the existing config.cloud settings. Today that's Groq, and only when
//     mentor/.env has its key and cloud.enabled isn't false. The key is read here and handed straight to the client:
//     it never goes into process.env.
// An unknown config.cloud.provider means NO cloud provider (fail closed), never a silent switch to another one.
// Adding another free provider later = a preset (providers/<name>.js) + an entry in CLOUD_PRESETS.

import { readKey } from "./openai-compatible.js";
import { GROQ, createGroq } from "./groq.js";
import { createOllama } from "./ollama.js";

export const CLOUD_PRESETS = {
  groq: { preset: GROQ, create: createGroq },
};

/**
 * config: Kiritan's settings (ollamaUrl, cloud). envFile: where keys are read from (null = no keys).
 * cloudClient / ollamaClient: ready-made clients (tests). A cloudClient wins over config and .env, like deps.cloud did.
 * Returns { local, cloud, cloudProblem, get(id), list() }.
 */
export function createRegistry({ config, envFile = null, cloudClient = null, ollamaClient = null } = {}) {
  const local = ollamaClient ?? createOllama({ url: () => config.ollamaUrl });
  let cloud = cloudClient ?? null;
  let cloudProblem = null;
  if (!cloud && config.cloud?.enabled) {
    const id = config.cloud.provider ?? "groq";
    const entry = Object.hasOwn(CLOUD_PRESETS, id) ? CLOUD_PRESETS[id] : null;
    if (!entry) {
      cloudProblem = `config.json names a cloud provider Kiritan doesn't know ("${id}"), so no cloud provider is used. Known: ${Object.keys(CLOUD_PRESETS).join(", ")}.`;
    } else {
      const apiKey = readKey(envFile, entry.preset.keyEnv);
      if (apiKey) cloud = entry.create({ apiKey, url: config.cloud.url });
    }
  }
  return {
    local,
    cloud,
    cloudProblem,
    get(id) {
      if (id === local.provider) return local;
      return cloud && id === cloud.provider ? cloud : null;
    },
    list() {
      return [cloud, local].filter(Boolean);
    },
  };
}
