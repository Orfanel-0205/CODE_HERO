// One error type for every cloud provider (M1 Step 1). A CloudError means "this provider can't help right now",
// so the caller moves on to the next allowed provider and, in the end, to Ollama on your laptop.
// reason says why:
//   "auth" | "payment-required" (HTTP 402, M1 Step 4) | "rate-limit" | "too-large" | "bad-request" | "server" |
//   "network" | "timeout"
// Stop is never a CloudError: it stays an AbortError, and Stop means stop (no fallback).

export class CloudError extends Error {
  constructor(message, { reason, status = null, retryAfterSeconds = null, provider = null } = {}) {
    super(message);
    this.name = "CloudError";
    this.reason = reason;
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
    this.provider = provider; // which provider failed ("groq"), so the router can pause the right one
  }
}

export function formatWait(seconds) {
  if (seconds < 90) return `${Math.max(1, Math.round(seconds))} s`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} min`;
  return `${Math.round(seconds / 3600)} h`;
}

/** Short words for the window: why a provider didn't answer. label is its name ("Groq"). */
export function describeProviderError(err, label) {
  switch (err?.reason) {
    case "auth": return `the ${label} key in mentor/.env isn't valid`;
    case "payment-required": return `${label} asked for payment (HTTP 402) and Kiritan never pays: ${label} is switched off`;
    case "rate-limit": return `${label}'s free limit is reached${err.retryAfterSeconds ? ` (back in about ${formatWait(err.retryAfterSeconds)})` : ""}`;
    case "too-large": return `the request was too big for ${label}'s free plan`;
    case "network": return `${label} can't be reached (no internet?)`;
    case "timeout": return `${label} took too long to answer`;
    case "server": return `${label} had a problem on its side`;
    default: return `${label} refused the request (${err?.message ?? "unknown error"})`;
  }
}
