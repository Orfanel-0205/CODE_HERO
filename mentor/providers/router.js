// Decides which provider answers one AI request.
// M1 Step 2: these are TODAY's rules, moved out of core.js unchanged, in this order:
//   1. no cloud provider (no key, or the cloud switched off)  → Ollama  "no-key"
//   2. screen text (Look, screen watch)                       → Ollama  "screen-text-stays-local"  (fixed in code)
//   3. a request with images                                  → Ollama  "images-stay-local"
//   4. the cloud provider is switched off / paused             → Ollama  "cloud-off" / "cloud-paused"
//   5. anything else, including a task kind nobody knows yet  → the cloud provider first, Ollama as the backup "cloud"
// M1 Step 3 adds the privacy classes here (private code and unknown kinds stay local). This step changes no decision.

/** Screen text and screenshots never leave the laptop. Fixed in code, not a setting. */
export const LOCAL_ONLY_KINDS = new Set(["screenshot", "watch"]);

/** A request carries an image when a message has an images list or its content is given as parts. */
export function hasImages(messages = []) {
  return messages.some((m) => m.images?.length || Array.isArray(m.content));
}

/**
 * kind: the task kind ("review", "question", ...). messages: the request. cloud: the cloud provider's id, or null.
 * cloudReady: can it be asked right now? cloudOff: is it switched off (bad key, model gone)? local: the local id.
 * Returns { cloud: boolean, reason, provider } (cloud and reason are exactly what chooseBrain returned before).
 */
export function chooseRoute({ kind, messages = [], cloud = null, cloudReady = false, cloudOff = false, local = "ollama" } = {}) {
  const stayLocal = (reason) => ({ cloud: false, reason, provider: local });
  if (!cloud) return stayLocal("no-key");
  if (LOCAL_ONLY_KINDS.has(kind)) return stayLocal("screen-text-stays-local");
  if (hasImages(messages)) return stayLocal("images-stay-local");
  if (!cloudReady) return stayLocal(cloudOff ? "cloud-off" : "cloud-paused");
  return { cloud: true, reason: "cloud", provider: cloud };
}
