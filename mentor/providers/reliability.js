// Retries for cloud requests (M1 Step 4). Pure logic: the clock, the random jitter and the waiting are injectable,
// so tests never really wait.
//
// Retried (at most maxRetries = 2 more attempts, exponential backoff with full jitter, never shorter than the
// provider's own retry-after):
//   - "network"     no connection, or the connection dropped BEFORE any answer arrived
//   - "server"      a 5xx error from the provider
//   - "rate-limit"  only when the provider says to wait at most shortWaitSeconds (5)
// Never retried:
//   - anything after the first streamed piece (an answer word OR hidden thinking): a retry could double the answer
//   - Stop (an AbortError), a wrong key, HTTP 402 payment, a bad or too-large request, a long rate limit
//   - a timeout: the whole timeout was already waited once, so the answer comes from Ollama instead

export const RETRY_DEFAULTS = { maxRetries: 2, baseMs: 500, maxMs: 4000, shortWaitSeconds: 5 };

/** May this failure be tried again? streamed: did any piece of an answer already arrive? */
export function isRetryable(err, { streamed = false, shortWaitSeconds = RETRY_DEFAULTS.shortWaitSeconds } = {}) {
  if (streamed || !err || err.name === "AbortError") return false;
  if (err.reason === "network" || err.reason === "server") return true;
  if (err.reason === "rate-limit") return err.retryAfterSeconds != null && err.retryAfterSeconds <= shortWaitSeconds;
  return false;
}

/** How long to wait before retry number `retry` (0 = the first retry): exponential, full jitter, ≥ retry-after. */
export function retryDelayMs(retry, { baseMs = RETRY_DEFAULTS.baseMs, maxMs = RETRY_DEFAULTS.maxMs, retryAfterSeconds = null, random = Math.random } = {}) {
  const ceiling = Math.min(maxMs, baseMs * 2 ** retry);
  const jittered = Math.round(random() * ceiling);
  return Math.max(jittered, retryAfterSeconds != null ? Math.ceil(retryAfterSeconds * 1000) : 0);
}

/** Waits ms milliseconds, or stops at once (with an AbortError) when signal is aborted: Stop always wins. */
export function abortableSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const abortError = () => Object.assign(new Error("Cancelled"), { name: "AbortError" });
    if (signal?.aborted) return reject(abortError());
    const timer = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(timer); reject(abortError()); };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Runs attempt(state) and retries temporary failures. The attempt sets state.streamed = true as soon as any piece of
 * an answer arrives; from then on a failure is never retried. onRetry({ retry, waitMs, reason }) runs before each wait.
 */
export async function withRetries(attempt, {
  maxRetries = RETRY_DEFAULTS.maxRetries, baseMs, maxMs, shortWaitSeconds, signal, random,
  sleep = abortableSleep, onRetry,
} = {}) {
  for (let retry = 0; ; retry++) {
    const state = { streamed: false };
    try {
      return await attempt(state);
    } catch (err) {
      if (signal?.aborted || retry >= maxRetries || !isRetryable(err, { streamed: state.streamed, shortWaitSeconds })) throw err;
      const waitMs = retryDelayMs(retry, { baseMs, maxMs, retryAfterSeconds: err.retryAfterSeconds, random });
      onRetry?.({ retry: retry + 1, waitMs, reason: err.reason });
      await sleep(waitMs, signal);
    }
  }
}
