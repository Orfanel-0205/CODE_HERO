// Provider health (M1 Step 4): pauses, the circuit breaker, "switched off", proactive rate limits, and background
// health checks. The state changes are pure functions with an injectable clock; the HealthMonitor gets its scheduler
// injected, so tests never really wait.
//
// After a request fails (after its retries):
//   auth               switched off: the key is wrong (until a restart)
//   payment-required   switched off: HTTP 402. Kiritan never pays (until a restart)
//   rate-limit         paused until the provider's retry-after (at most 24 h)
//   network / timeout / server   the CIRCUIT OPENS: paused 60 s, doubling on each new failure up to 10 min. When the
//                      pause ends, the next request is a single-attempt probe ("half-open"); only a working CHAT
//                      answer closes the circuit and resets the backoff. While it's open, a health check on a FREE
//                      endpoint (the model list, no chat tokens) may end the pause early, but only once per failure
//                      streak, and it never resets the backoff (healthCheckPassed).
//   too-large / bad-request      only that one request

export const HEALTH_DEFAULTS = {
  circuitOpenSeconds: 60, circuitMaxOpenSeconds: 600, maxPauseSeconds: 86400,
  checkSeconds: 60, checkMaxSeconds: 600,
};

export function newHealthState() {
  return { pausedUntil: 0, pauseKind: null, disabledReason: null, limits: null, lastFallback: null, openCount: 0, earlyProbeUsed: false };
}

function pause(state, now, seconds, kind) {
  state.pausedUntil = now + Math.max(1, seconds) * 1000;
  state.pauseKind = kind;
}

/** After a failed request. Returns "disabled" | "paused" | "circuit-open" | "none". */
export function recordFailure(state, err, { now = Date.now(), label = "The provider", options = HEALTH_DEFAULTS } = {}) {
  state.lastFallback = { at: new Date(now).toISOString(), reason: err.reason };
  switch (err.reason) {
    case "auth":
      state.disabledReason = `The ${label} key isn't valid. Check mentor/.env, then restart Kiritan.`;
      return "disabled";
    case "payment-required":
      state.disabledReason = `${label} asked for payment (HTTP 402). Kiritan never pays, so ${label} is switched off until you restart Kiritan.`;
      return "disabled";
    case "rate-limit":
      pause(state, now, Math.min(options.maxPauseSeconds, err.retryAfterSeconds ?? 60), "rate-limit");
      return "paused";
    case "network": case "timeout": case "server": {
      const seconds = Math.min(options.circuitMaxOpenSeconds, options.circuitOpenSeconds * 2 ** state.openCount);
      state.openCount++;
      pause(state, now, seconds, "circuit");
      return "circuit-open";
    }
    default:
      return "none";
  }
}

/**
 * After a real CHAT answer worked: the circuit closes and the backoff starts over. (A health check never calls this.)
 * A rate-limit pause is NOT lifted by this, and nothing here ever clears "switched off" (a bad key, HTTP 402).
 */
export function recordSuccess(state) {
  state.openCount = 0;
  state.earlyProbeUsed = false;
  if (state.pauseKind === "circuit") {
    state.pausedUntil = 0;
    state.pauseKind = null;
  }
}

/**
 * A FREE health check (the model list) worked while the circuit was open. That proves the provider is REACHABLE, not
 * that chat works. So it may end the pause early only ONCE per failure streak (the next request is then a single
 * probe); if that probe fails too, the full doubling pauses apply until a real chat answer works. It never resets
 * the backoff (openCount) and never touches "switched off". Returns true if it ended the pause.
 * (M1 Step 4 check 1, the learner: a passing /models check must not reset the backoff while chat keeps failing.)
 */
export function healthCheckPassed(state) {
  if (state.disabledReason || state.pauseKind !== "circuit" || state.earlyProbeUsed) return false;
  state.pausedUntil = 0;
  state.pauseKind = null;
  state.earlyProbeUsed = true;
  return true;
}

/** Is the next request a probe after an outage? Then it gets ONE attempt (no retries). */
export function isProbe(state) {
  return state.openCount > 0;
}

/** Remembers the provider's limit headers, with the time they were read (their reset times count from then). */
export function recordLimits(state, limits, { now = Date.now() } = {}) {
  if (limits && Object.values(limits).some((v) => v != null)) state.limits = { ...limits, at: now };
}

/**
 * BEFORE sending: would this request break a limit the provider already told us about? Then it's not sent: the
 * provider is paused until that limit resets, and the answer comes from Ollama. Returns null, or { reason, seconds }.
 *   - 0 requests left today              → paused until the daily reset
 *   - fewer tokens left this minute than the question + room for an answer → paused until the minute resets
 */
export function limitProblem(state, { neededTokens = 0, now = Date.now(), options = HEALTH_DEFAULTS } = {}) {
  const l = state.limits;
  if (!l) return null;
  const age = (now - (l.at ?? now)) / 1000;
  if (l.requestsLeftToday === 0 && (l.requestsResetSeconds == null || age < l.requestsResetSeconds)) {
    const seconds = Math.min(options.maxPauseSeconds, Math.max(1, (l.requestsResetSeconds ?? 3600) - age));
    pause(state, now, seconds, "rate-limit");
    return { reason: "daily-limit", seconds };
  }
  if (l.tokensLeftThisMinute != null && neededTokens > l.tokensLeftThisMinute && (l.tokensResetSeconds == null || age < l.tokensResetSeconds)) {
    const seconds = Math.max(1, (l.tokensResetSeconds ?? 60) - age);
    pause(state, now, seconds, "rate-limit");
    return { reason: "minute-limit", seconds };
  }
  return null;
}

/**
 * Background health checks while a provider is down. check() → true (healthy) / false; it must use a FREE endpoint.
 * Starts at checkSeconds, doubles after each failed check up to checkMaxSeconds, and stops after the first success
 * (onHealthy) or stop(). schedule(fn, ms) returns a cancel function (default: an unref'd setTimeout).
 */
export class HealthMonitor {
  constructor({ check, onHealthy, schedule = defaultSchedule, options = HEALTH_DEFAULTS } = {}) {
    this.check = check;
    this.onHealthy = onHealthy;
    this.schedule = schedule;
    this.options = options;
    this.cancel = null;
    this.delayMs = 0;
    this.checks = 0;
  }

  get running() {
    return this.cancel !== null;
  }

  start() {
    if (this.running) return;
    this.delayMs = this.options.checkSeconds * 1000;
    this.next();
  }

  next() {
    this.cancel = this.schedule(() => this.tick(), this.delayMs);
  }

  async tick() {
    this.checks++;
    let healthy = false;
    try { healthy = (await this.check()) === true; } catch { healthy = false; }
    if (!this.running) return; // stopped while checking
    if (healthy) {
      this.cancel = null;
      this.onHealthy?.();
      return;
    }
    this.delayMs = Math.min(this.options.checkMaxSeconds * 1000, this.delayMs * 2);
    this.next();
  }

  stop() {
    this.cancel?.();
    this.cancel = null;
  }
}

function defaultSchedule(fn, ms) {
  const timer = setTimeout(fn, ms);
  timer.unref?.();
  return () => clearTimeout(timer);
}
