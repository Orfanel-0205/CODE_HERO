// Local usage tracking (M1 Step 5): how much each AI provider was used, per day, in logs/provider-usage.json.
// LOCAL ONLY: no analytics, no telemetry; nothing here is ever sent anywhere.
//
// A record holds ONLY numbers and fixed labels: never a prompt, code, an answer, an error message or a secret
// (sanitizeStore drops anything else before it's written).
//
// Tokens are kept in two separate groups that are never added together:
//   reported   the provider's own numbers (Groq's usage field, Ollama's prompt_eval_count / eval_count)
//   estimated  ≈ characters ÷ 3.5, ONLY for a count the provider didn't report (Ollama leaves the prompt count out
//              when the prompt was cached; a provider may send no usage at all). A missing report is never a 0.

export const CHARS_PER_TOKEN = 3.5;
export const KEEP_DAYS = 31;
export const ERROR_REASONS = ["auth", "payment-required", "rate-limit", "too-large", "bad-request", "server", "network", "timeout", "ollama-timeout", "other"];
const COUNTERS = ["requests", "retries", "fallbacks", "notSent", "healthChecks"];
const EVENT_COUNTER = { request: "requests", retry: "retries", fallback: "fallbacks", notSent: "notSent", healthCheck: "healthChecks" };
const TOKEN_FIELDS = ["reportedPrompt", "reportedCompletion", "estimatedPrompt", "estimatedCompletion", "reportedRequests", "estimatedRequests"];
const LIMIT_FIELDS = ["requestsPerDay", "requestsLeftToday", "tokensPerMinute", "tokensLeftThisMinute"];
const PROVIDER_ID = /^[a-z][a-z0-9-]{0,30}$/;

/** About how many tokens a text is (an ESTIMATE, labeled as one wherever it's shown). */
export function estimateTokens(text) {
  return Math.ceil(String(text ?? "").length / CHARS_PER_TOKEN);
}

export function emptyStore() {
  return { version: 1, days: {} };
}

function emptyProvider() {
  return {
    ...Object.fromEntries(COUNTERS.map((k) => [k, 0])),
    errors: {},
    tokens: Object.fromEntries(TOKEN_FIELDS.map((k) => [k, 0])),
    limits: null,
    model: null,
  };
}

function slot(store, day, provider) {
  if (!PROVIDER_ID.test(provider)) throw new Error(`Not a provider id: ${provider}`);
  store.days[day] ??= {};
  store.days[day][provider] ??= emptyProvider();
  return store.days[day][provider];
}

const count = (n) => (Number.isFinite(n) && n >= 0 ? Math.round(n) : null);

/**
 * Records one event for one provider on one day. event:
 *   { request: true } · { retry: true } · { fallback: true } · { notSent: true } · { healthCheck: true }
 *   { error: "server" }                                 (an unknown reason is recorded as "other")
 *   { tokens: { prompt, completion }, estimate: { prompt, completion } }
 *       prompt / completion: the provider's REPORTED numbers, or null/undefined when it didn't report them;
 *       estimate.*: text lengths used ONLY for the counts that weren't reported
 *   { limits: { requestsPerDay, ... } } · { model: "gpt-oss-120b" }
 */
export function recordUsage(store, { day, provider, ...event }) {
  const p = slot(store, day, provider);
  for (const [name, counter] of Object.entries(EVENT_COUNTER)) if (event[name] === true) p[counter]++;
  if (event.error) {
    const reason = ERROR_REASONS.includes(event.error) ? event.error : "other";
    p.errors[reason] = (p.errors[reason] ?? 0) + 1;
  }
  if (event.tokens || event.estimate) {
    const reported = event.tokens ?? {};
    let estimatedSomething = false;
    for (const part of ["prompt", "completion"]) {
      const n = count(reported[part]);
      const key = part === "prompt" ? "Prompt" : "Completion";
      if (n != null) p.tokens[`reported${key}`] += n;
      else if (event.estimate?.[part] != null) {
        p.tokens[`estimated${key}`] += count(event.estimate[part]) ?? 0;
        estimatedSomething = true;
      }
    }
    if (count(reported.prompt) != null || count(reported.completion) != null) p.tokens.reportedRequests++;
    if (estimatedSomething) p.tokens.estimatedRequests++;
  }
  if (event.limits) {
    const limits = Object.fromEntries(LIMIT_FIELDS.map((k) => [k, count(event.limits[k])]));
    if (Object.values(limits).some((v) => v != null)) p.limits = limits;
  }
  if (typeof event.model === "string") p.model = event.model.slice(0, 60).replace(/[^\w.:/-]/g, "");
  return store;
}

/** Keeps the last KEEP_DAYS days (by date). */
export function pruneDays(store, keep = KEEP_DAYS) {
  const days = Object.keys(store.days).sort();
  for (const day of days.slice(0, Math.max(0, days.length - keep))) delete store.days[day];
  return store;
}

/**
 * The only shape that's ever written: day keys, provider ids, counters, error labels, token numbers, limit numbers,
 * a short model name. Anything else (a stray string, an extra field) is dropped.
 */
export function sanitizeStore(store) {
  const out = emptyStore();
  for (const [day, providers] of Object.entries(store?.days ?? {})) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    for (const [id, p] of Object.entries(providers ?? {})) {
      if (!PROVIDER_ID.test(id)) continue;
      const clean = slot(out, day, id);
      for (const k of COUNTERS) clean[k] = count(p?.[k]) ?? 0;
      for (const [reason, n] of Object.entries(p?.errors ?? {})) if (ERROR_REASONS.includes(reason) && count(n)) clean.errors[reason] = count(n);
      for (const k of TOKEN_FIELDS) clean.tokens[k] = count(p?.tokens?.[k]) ?? 0;
      if (p?.limits) clean.limits = Object.fromEntries(LIMIT_FIELDS.map((k) => [k, count(p.limits[k])]));
      if (typeof p?.model === "string") clean.model = p.model.slice(0, 60).replace(/[^\w.:/-]/g, "");
    }
  }
  return out;
}

/** Today's numbers for one provider (zeros when nothing happened yet). */
export function providerDay(store, day, provider) {
  return store.days?.[day]?.[provider] ?? emptyProvider();
}
