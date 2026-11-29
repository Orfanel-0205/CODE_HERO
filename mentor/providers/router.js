// Decides which provider answers one AI request (M1 Step 3: the privacy policy is on).
// The checks, in order:
//   1. screen text, screenshots, images                      → Ollama  "screen-text-stays-local" / "images-stay-local"
//   2. anything that isn't a general question you opted into → Ollama  "private-code-stays-local"
//      (every code task, every unknown kind, and any general question that fails a content check: providers/policy.js)
//   3. no cloud provider (no key, or the cloud switched off)  → Ollama  "no-key"
//   4. the cloud provider's privacy class isn't allowed       → Ollama  "provider-not-allowed"
//      (only "no-training"; "may-train" only if config.privacy.mayTrainProviders is true; "unknown" never)
//   5. the cloud provider is switched off / paused            → Ollama  "cloud-off" / "cloud-paused"
//   6. otherwise (a checked general question)                 → the cloud provider first, Ollama as the backup "cloud"
// Never trade privacy for availability: when the cloud can't take a request, it goes to Ollama, never to a weaker
// provider. Before M1 Step 3, rule 2 didn't exist (every non-screen request went to the cloud when it was ready).

import { LOCAL_ONLY_KINDS, hasImages, classifyRequest, mayReceive } from "./policy.js";

export { LOCAL_ONLY_KINDS, hasImages };

/**
 * kind, messages: the request. optIn: true only for a question the learner marked "general, no code" (per question).
 * cloud: the cloud provider's id, or null. cloudPrivacy: its privacy class. cloudReady / cloudOff: its state.
 * Returns { cloud, reason, provider, privacy, dataClass, why, optIn }. cloud and reason keep their old meaning.
 */
export function chooseRoute({
  kind, messages = [], optIn = false, cloud = null, cloudPrivacy = "unknown", cloudReady = false, cloudOff = false,
  local = "ollama", allowMayTrain = false, allowCloud = true,
} = {}) {
  const policy = classifyRequest({ kind, messages, optIn });
  const facts = { dataClass: policy.dataClass, why: policy.why, optIn: optIn === true };
  const stayLocal = (reason) => ({ cloud: false, reason, provider: local, privacy: "local", ...facts });
  if (policy.dataClass === "screen") return stayLocal(policy.why === "images" ? "images-stay-local" : "screen-text-stays-local");
  if (policy.dataClass !== "general") return stayLocal("private-code-stays-local");
  // M1 Step 4 (the learner's rule): the window showed 💻 for this question, so it stays local even if the cloud
  // became available in the meantime. Never less private than what was shown.
  if (allowCloud !== true) return stayLocal("kept-local-as-shown");
  if (!cloud) return stayLocal("no-key");
  if (!mayReceive("general", cloudPrivacy, { allowMayTrain })) return stayLocal("provider-not-allowed");
  if (!cloudReady) return stayLocal(cloudOff ? "cloud-off" : "cloud-paused");
  return { cloud: true, reason: "cloud", provider: cloud, privacy: cloudPrivacy, ...facts };
}

const WHY_TEXT = {
  "looks-like-code": "your question looks like it contains code",
  "file-path": "your question mentions a file path or a link",
  "terminal-output": "your question looks like terminal output or an error trace",
  secret: "your question contains something that looks like a secret",
  "personal-data": "your question contains an email address",
  "too-long": "your question is too long to check safely",
  attachment: "something is attached to the question",
  "unexpected-shape": "the question couldn't be checked safely",
  "could-not-check": "the question couldn't be checked safely",
  "code-task": "it's about your code",
  "unknown-kind": "Kiritan doesn't know this kind of task, so it stays local",
};
const PRIVACY_TEXT = {
  "no-training": "it doesn't train on your data, but may keep it up to 30 days",
  "may-train": "it MAY train on what you send",
  unknown: "its data policy is unknown",
};

/**
 * One plain sentence for the window: where this request goes and why, shown BEFORE it's sent.
 * Returns { cloud, provider, privacy, reason, why, text }.
 */
export function describeDestination(route, { cloudLabel = "the cloud provider", localLabel = "Ollama", localAvailable = true } = {}) {
  let text;
  if (route.cloud) {
    text = `☁ Goes to ${cloudLabel} (${PRIVACY_TEXT[route.privacy] ?? PRIVACY_TEXT.unknown}). Only your question is sent.`;
  } else if (!localAvailable) {
    // M1 Step 6: the line is a promise, so it never promises an answer nobody can give (and nothing goes elsewhere).
    text = `💻 No AI answer: ${localLabel} isn't running (nothing sent).`;
  } else if (route.reason === "private-code-stays-local" && route.why === "no-opt-in") {
    text = `💻 Stays on this laptop (${localLabel}), with your open file.`; // the everyday case: one short line
  } else {
    const where = `💻 Stays on this laptop (${localLabel})`;
    const why = {
      "screen-text-stays-local": "screen text never leaves",
      "images-stay-local": "images never leave",
      "private-code-stays-local": WHY_TEXT[route.why] ?? "it can't be shown to be a general question",
      "no-key": `no cloud provider is set up`,
      "kept-local-as-shown": "that's where the line said it would go when you sent it",
      "provider-not-allowed": `${cloudLabel}'s data policy isn't allowed for questions`,
      "cloud-off": `${cloudLabel} is switched off`,
      "cloud-paused": `${cloudLabel} is paused right now (free limit or outage)`,
    }[route.reason] ?? "it stays local";
    text = `${where}: ${why}.`;
  }
  return { cloud: route.cloud, provider: route.provider, privacy: route.privacy, reason: route.reason, why: route.why, text };
}
