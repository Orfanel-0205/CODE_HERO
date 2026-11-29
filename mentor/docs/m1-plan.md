# M1 "Providers, Privacy Routing & Reliability": Approved Plan and Implementation Checklist

**Status:** architecture approved by the learner on 2026-11-28 with decisions 1–4 below. **Step 0 in progress.** Test numbers: [m1-baseline.md](m1-baseline.md). The M0 foundation this builds on: [m0-report.md](m0-report.md), [security.md](security.md).
**Rule for every step:** inspect → change the smallest safe thing → run the full baseline ([m1-baseline.md](m1-baseline.md)) → report exact results → the learner commits → **wait for the learner's OK before the next step.**

## Hard constraints (from the learner, in force for all of M1)

- **$0 budget.** No paid API, paid hosting, subscription or credit-card commitment. If a feature needs one, propose a genuinely free alternative or defer it. **Never silently introduce a cost.**
- No new paid dependencies or services. (M1 plans **no new dependencies at all**: Node's built-in `fetch`, local JSON files.)
- Preserve existing functionality and tests. When the privacy policy changes what a test expects (Step 3), every changed check is listed in the report; none is deleted silently.
- Ollama stays fully usable without any cloud provider.
- **Never weaken privacy to improve availability.** A blocked request goes to Ollama or fails with a clear message; it never goes to a weaker provider.
- Automated tests use fakes only. **No real API quota** in `npm test` or `npm run test:e2e`. The benchmark (`npm run bench`) stays the only real-quota tool, and only the learner starts it.
- Unchanged from M0: `guards.js` is never weakened; screen text and images never go to the cloud (`LOCAL_ONLY_KINDS`); keys live only in `mentor/.env`; secrets become one-way placeholders before any AI call; the learner runs every `git add` / `commit` / `tag`.

## Words used precisely in this plan (and in all M1 docs)

**Provider privacy classes**, strongest first:

| Class | Meaning | Today |
|---|---|---|
| `local` | Runs on this laptop; nothing leaves it | Ollama |
| `no-training` | The provider says it doesn't train on API data. **It may still keep the data** (Groq: up to 30 days for reliability and abuse checks, unless Zero Data Retention is on; its own pages describe retention inconsistently) | Groq |
| `may-train` | The provider's free tier may use the data to train or improve models | none configured |
| `unknown` | **The default for every new provider** until the learner classifies it | — |

**`no-training` never means local, private, or zero retention.** No UI text or doc may say or imply that.

**Data classes** (what a request carries):

| Class | Meaning | Who may receive it |
|---|---|---|
| `screen` | Screen text (OCR), screenshots, images | `local` only, **fixed in code** |
| `private-code` | Source files, selections, diffs, terminal output, editor context (open file, unsaved text, problems list), file trees, project plans | `local` only (decision 1) |
| `general` | A question with **no** code, file, terminal or editor context attached | `local` or `no-training` (decisions 1 and 3) |

**Fail closed** (as in M0): if Kiritan can't tell what a request carries, it treats it as `private-code`. If no allowed provider is available, the request goes to Ollama; if Ollama is down too, Kiritan says so clearly and doesn't send it anywhere.

## The learner's decisions (2026-11-28)

1. **Groq is strict (option b).** Private code, source files, diffs, terminal output, editor context and screen content stay local through Ollama. Groq may receive general questions that contain no private code or confidential information. Don't equate no-training with local processing or zero retention. Fail closed.
2. **Unknown task kinds are `private-code`.** Unknown or unclassified tasks never bypass privacy restrictions.
3. **`may-train` providers are off by default.** They stay disabled unless the learner explicitly changes the configuration, and requests are **never** routed to them when other providers fail.
4. **Schemas and the visible "Why" are deferred** to a later milestone. M1 = provider abstraction, privacy routing, reliability, usage tracking, graceful fallback.

## Target architecture

```
callers (unchanged) → core.askAI(kind, messages)
                         │ M0: protectMessages (secrets → placeholders), audit
                         ▼
                 providers/router.js ── which data is this? (task policy + content check, fail closed)
                         │              which providers may see it? (privacy classes + config)
                         │              which of those are healthy and within limits right now?
                         ▼  candidate chain, always ending with Ollama
        providers/openai-compatible.js        providers/ollama.js
        (Groq = a preset; others later)      (wraps ai.js; one model in the GPU)
                         ▲
   reliability.js (timeouts, retries + backoff, local limits) · health.js (checks, circuit breaker)
   usage.js (local counters) · errors.js (one error type)
```

**Cost guard (code, not just docs):** a provider is used only if it is marked `cost: "free"` **and** has a key in `mentor/.env`; only allowlisted model names; on OpenRouter-style providers only `:free` model IDs; HTTP 402 (payment required) switches the provider off with "This provider wants payment. Kiritan never pays." Out of the box only Groq (if keyed) and Ollama exist.

**Reliability:** per-provider timeouts; retries only for temporary errors (network, 5xx, 429 with a short wait) and **only before the first token** (no doubled answers), exponential backoff with jitter, at most 2, Stop always wins; local request/token windows plus the provider's limit headers; 429 pauses until retry-after, a daily cap pauses until local midnight; health checks at start and in the background while a provider is paused or down (60 s, backing off to 10 min), **only on free endpoints** (`/models`, `/api/tags`); a circuit breaker; the chain always ends with Ollama; `job-reset` (throw away a half answer, restart locally) stays.

**Usage:** `logs/provider-usage.json` per local day and provider (requests, prompt/completion tokens, retries, fallbacks, rate-limit hits, errors by reason), Ollama included. Shown in the Today tab. Nothing is sent anywhere.

## Modules: keep, wrap, change, add

| Module | Plan |
|---|---|
| `privacy.js`, `audit.js`, `sandbox.js`, `guards.js`, `prompts.js`, `verify.js`, `exercises.js`, `teaching.js`, `cowork.js`, `planner.js`, `gitcoach.js`, `bridge.js`, `live.js`, `db.js` | **Keep unchanged.** They keep calling `askAI` / `talkToAI` the same way. (Step 3 may add a data-class tag at the few call sites that build requests; no logic change.) |
| `ai.js` | **Keep**, wrapped by `providers/ollama.js` |
| `cloud.js` | **Keep as a thin compatibility layer** (`createGroq`, `readApiKey`, `CloudError` …) for the benchmark and old tests; its insides move into the adapter |
| `core.js` | **Change:** `chooseBrain`, `cloudReady`, `cloudFailed`, `askCloud`, the usage counters and `checkCloud` delegate to the router, registry and usage modules. `askAI`'s signature, M0 privacy and audit stay; audit records gain provider, data class and privacy class |
| `app/main.js`, `app/renderer.js` | **Change:** per-provider usage in Today; the provider and its privacy class in the job label |
| `DEFAULT_CONFIG` (`core.js`) | **Add** `providers` + `privacy` sections. Steps 1–2 reproduce today's behavior exactly; Step 3 switches on decision 1 |
| `bench/run.mjs`, `tests/helpers/fake-groq.js` | **Change** to use the registry and a generic fake OpenAI-compatible server (the old name keeps working) |
| `providers/*` (about 6 files), new tests, this plan, `m1-baseline.md` | **New** |

## Step checklist

### Step 0: Baseline and tag check (2026-11-28)
- [x] The learner tagged `m0` (annotated tag → `d087505`, = HEAD; working tree clean). Checked with read-only Git only.
- [x] Full baseline measured ([m1-baseline.md](m1-baseline.md)): the same as the final M0 baseline (255 unit; 9 suites / 150 checks; VS Code 8; real database 8), with the code suite counted from a rerun at the default window size (finding 5)
- [x] This plan written; the learner's decisions recorded
- [x] `m0-report.md` corrected: M1's scope comes from the Kiritan 2.0 roadmap and the learner's M1 requirements, not from PLAN.md

### Step 0: what I found (inspection for decision 1)
1. **Every typed question carries private code today.** `askQuestion` (core.js) attaches the file open in VS Code, or else the file changed most recently, plus its check results, editor facts and terminal output when there are some. Explain, Teach, Guided, Hint, Problem, Debug, Pair, review and all Code-with-me kinds carry code too. **So under decision 1, no request Kiritan makes today is `general`, and Groq would receive nothing** until a deliberate "general question" path exists. This is an open decision for Step 3 (below).
2. **24 task kinds** appear in the code (`kind: "…"`), not the 23 I estimated in the proposal; some are activity events, not AI calls. Step 3 builds the policy table from the real `askAI` call sites, with a test that fails if a kind reaches the router unclassified (and it's `private-code` anyway, decision 2).
3. **A project plan sends the project's file list** (`planner.js`, up to 60 paths) and the goal, which may be a business idea. Plans are `private-code`.
4. `mentor/config.json` has no `cloud` section, so today's defaults apply (Groq on when keyed). **Until Step 3, code still goes to Groq exactly as before**, because Steps 1–2 change no behavior. The learner can keep everything local in the meantime with `"cloud": { "enabled": false }` in `config.json`; the window tests read that same file, so the cloud suite would then fail until tests get their own setting.
5. **The window tests share the learner's saved window size** (`mentor/cache/window.json`, like the shared localStorage already noted in CLAUDE.md). The real window had been narrowed to 381 px since M0, so the code suite's "Accept is on screen without scrolling" check failed in the full pass and passed at the default size. This was already there before M1; it's not an M1 regression. Two small fixes are proposed for the learner's approval (Open decisions, item 2).

### Before Step 1: test-isolation fix ✅ (2026-11-28, the learner chose "a separate small fix before Step 1")
- [x] `app/main.js`: `MENTOR_WINDOW_FILE` (the window size file) and `MENTOR_SESSION_DATA_DIR` (web storage via `app.setPath("sessionData")`; `userData` and the single-instance lock unchanged). Both are read only when set, so Kiritan behaves exactly as before for the learner.
- [x] `tests/e2e/cdp.mjs`: every launch gets its own window file and web storage inside its temp folder; cleanup retries while Electron's helper processes let go; `personalWindowState()` fingerprints the learner's window settings
- [x] `tests/e2e/code.e2e.mjs`: +2 checks (starts from defaults; the learner's settings unchanged after the run)
- [x] Found while fixing: the tests were also **writing** to the learner's localStorage (`collapsed`, `codeRow`), not just reading the window size
- [x] Results in [m1-baseline.md](m1-baseline.md): 255 unit; 9 suites / 152 checks in one pass with the real window at 381 px; VS Code 8; the learner's fingerprint was unchanged
- [x] The Accept-button scrolling improvement: a separate proposal; the learner approved Option A (below)

### The Accept-button fix ✅ (2026-11-28, the learner approved Option A: CSS only)
- [x] `app/style.css`: the Code-with-me card's button row (`#proposal-panel > .row` only; the Plan and Git cards share the class and are unchanged) is `position: sticky; bottom: 0`. A **scroll-state container query** (`@container scroll-state(stuck: bottom)`) shows a solid band behind the buttons **only while they're pinned**. No JavaScript changed.
- [x] `tests/e2e/layout.e2e.mjs` (new window suite #10; in `npm run test:e2e`): two launches at **460 px** (the default) and **380 px** (the narrowest the window allows, `minWidth: 380`; the real window was at 381). Each launch picks its size with its own window file. The suite checks the title + Accept on screen, the band (solid, reaches the bottom edge) while pinned, no band when not pinned, nothing hidden at the end of the card, and the blocked card's title + 🔑 Move + Reject at 380 px. Screenshots: `bench/results/e2e-layout-*.png`.
- [x] **Red first:** with `style.css` as committed (no fix), the suite failed at 380 px ("title AND Accept on screen"). The fix was then restored byte for byte (same SHA-256).

### The Accept-button fix: what I found (all from looking at screenshots, after the tests had passed)
1. **The first version let text show below and through the pinned buttons.** Measured: the row stopped 10 px above the visible bottom edge (`.content` has 10 px of bottom padding), and `--card` is 95% opaque. Both now have checks.
2. **A solid row then changed the default look:** at 460 px it was a slightly darker band than the card, because the card itself is 95% opaque over whatever is behind the window. Fixed with the scroll-state query, so the band exists only while pinned. At 460 px the card has the old layout: checked in the DOM (no band, no row background, the original margins), and the screenshot looks the same as M0's (compared by eye, not pixel by pixel).
3. **My first probe of the scroll-state query tested nothing:** Kiritan's Content-Security-Policy (`style-src 'self'`) blocks injected `<style>` tags, which is good for the app. The second probe used a constructable stylesheet (CSSOM) and measured the real behavior before I changed `style.css`.

### Step 1: Extract the OpenAI-compatible adapter (no behavior change, plus one bug fix) ✅ (2026-11-28)
- [x] **Characterization tests first:** 11 tests in `tests/openai-compatible.test.js` pin down what the Groq client did (the exact request body, every HTTP error → reason, the reasoning_effort retry, timeouts, Stop, broken streams, the key never shown, the window's words). They ran against the **old** `cloud.js` before any code moved: 10 passed, and 1 found a bug (below).
- [x] `providers/openai-compatible.js`: the generic adapter (SSE streaming, hidden thinking, error mapping, rate-limit headers, `reasoning_effort` fallback, key kept inside and redacted). Per-provider settings: `answerLengthParam`, `reasoningEffort`, `usageOf`.
- [x] `providers/groq.js`: Groq as a preset with exactly the old requests. `providers/errors.js`: `CloudError` (same name and reasons, plus `provider`) and `describeProviderError` (Groq's words unchanged).
- [x] `cloud.js` is the thin compatibility layer: same exports, so `core.js` and `bench/run.mjs` are unchanged
- [x] `tests/helpers/fake-openai.js`: the generic fake (401 / 402 / 413 / 429 + retry-after / 5xx / hang / broken stream / error event in the stream / slow first token / limit headers / either usage field); `fake-groq.js` is now a thin wrapper with the same API (the 5 unit files using it: 47/47 before the extraction)
- [x] 7 generic tests: a made-up second provider defined only by settings, the key only in the Authorization header, the provider id on errors, the think filter cut at every piece size 1–12, `readKey`
- [x] Baseline: see [m1-baseline.md](m1-baseline.md)

### Step 1: what I found
1. **Bug (already there before M1): hidden thinking leaked when a `<think>` tag arrived cut into pieces** (`"<th"` + `"ink>"`). The old client only recognized a whole tag inside one piece. The existing test missed it because its 12-character pieces always carried the whole tag. **Fixed** in the generic adapter: a piece that ends with the start of a tag is held back until the next piece. That's the one deliberate behavior change in Step 1; whole tags and normal `<` in code behave exactly as before (tested at every piece size 1–12). Real exposure was low for Groq's gpt-oss, which sends its thinking in a separate `reasoning` field, but the rule "thinking is never shown" now holds for any provider.
2. **The secret scanner flagged 4 lines in my new files** (false alarms that would have blocked the commit): a setting named `maxTokensField` with the value `"max_tokens"` (3 lines), and a made-up test key written as a literal. I renamed the setting `answerLengthParam` and built the test key at runtime, as M0 requires. The scanner itself wasn't weakened.
3. **Process slips, both caught before reporting:** I appended test code with a shell heredoc (CLAUDE.md says Write/Edit only). The backslashes turned out intact; from now on it's Write/Edit only. I also renamed the setting while a window run was in progress, so that run only counts as a sanity check, and the Step 1 numbers come from a clean rerun.

### Step 2: Ollama adapter, registry, router with today's rules (no routing change) ✅ (2026-11-29)
**Note for the reader:** Step 2 keeps **today's** routing on purpose (the approved plan). So code still goes to Groq after Step 2; decision 1 (code stays local) switches on in Step 3.
- [x] **Characterization first:** 5 tests in `tests/router.test.js` pin down where all 24 task kinds (plus an unknown one) go in every state: no cloud, ready, images, paused, off, and which check wins. They go through the public `mentor.chooseBrain()` and ran against the **old** `core.js` first: 5/5 passed.
- [x] `providers/ollama.js`: Ollama with the same shape as the cloud clients (it wraps `ai.js`; the address is read on every call). `core.js`'s direct Ollama calls (list, show, load, unload ×2, chat) now go through it.
- [x] `providers/registry.js`: builds the providers from the existing `config.cloud` settings and `mentor/.env`. Ollama is always there; Groq only with a key and `cloud.enabled`; a ready-made client (`deps.cloud`, tests) still wins. `core.js` keeps `mentor.cloud` and adds `mentor.providers` and `mentor.ollama`.
- [x] `providers/router.js`: `chooseRoute()` has today's 5 rules in today's order. `LOCAL_ONLY_KINDS` moved here (`core.js` re-exports it, so the public import still works). `chooseBrain()` delegates to it and still returns `{ cloud, reason }`, plus a new `provider` field. `cowork.js`, `planner.js` and `gitcoach.js` are unchanged.
- [x] `tests/helpers/network-guard.mjs`, loaded by `npm test` (`--import`) into every test process: a connection to a non-local address is refused **and fails the test**, even if the code swallows the error. `tests/network-guard.test.js` (7 tests) proves the wiring, the refusals (fetch, http), that fakes still work, and that a swallowed refusal still fails a run. It aims only at addresses that can't reach anyone (203.0.113.x, `.invalid`). Checked first: `--import` really runs in each test file's own process.
- [x] 6 tests for the new modules (pure router, `provider` field, registry, unknown provider, Ollama adapter against the fake Ollama, `core.js` using the registry)
- [x] Baseline: see [m1-baseline.md](m1-baseline.md)

### Step 2: what I found
1. **The guard caught the bridge test on its first run.** "The bridge only listens on 127.0.0.1" connects to this laptop's own network address on purpose, to prove the bridge does **not** answer there. Telling the guard to expect a refusal would have made that test pass for the wrong reason (the guard refusing, not the bridge). Instead, "local" means loopback **plus this machine's own addresses**: Windows delivers a connection to your own address inside the machine, and it never goes out on the network. Another device's address stays blocked (tested with a neighbor address on the same network).
2. **Deviation, documented (fail closed):** if `config.cloud.provider` names a provider Kiritan doesn't know, there's now **no** cloud provider, and Kiritan warns once at start. Before, the setting was ignored and Groq was used with `GROQ_API_KEY`, a silent switch. The learner's `config.json` has no `cloud` section, so nothing changes today.
3. **For Step 3:** today an **unknown task kind goes to the cloud** (pinned by the characterization test). Decision 2 changes that to `private-code` (local) in Step 3, and that test will be updated then, listed as a policy change.
4. My new core test first failed with `EPERM` in its cleanup: I had registered "delete the folder" before "shut down". Shut down first, then delete (the M0 Step 5 lesson). 3 runs in a row passed after that.
5. **Review fix (the learner): the bridge test could pass for the wrong reason.** Measured: on this laptop, Windows takes about **2 s** to refuse a connection to its own address (`ECONNREFUSED` after 2,036 ms), and the old test gave up after **1 s**, so it always "passed" on its own timeout. A firewall or the guard would have looked the same. The test now checks four things: what Windows says the bridge listens on (`netstat`: `127.0.0.1:<port>` only, not `0.0.0.0` or `[::]`); a **positive control** (a server listening on every address is reachable through the same address, 8 ms); a real `ECONNREFUSED` (not a timeout); and that the guard blocked nothing. **Mutation check:** with `bridge.js` temporarily listening on `0.0.0.0`, the test failed (`netstat` showed `0.0.0.0:<port>`); `bridge.js` was then restored byte for byte (same SHA-256, no Git diff).

### Step 3: Privacy classes and task routing (decision 1 switches on) ✅ (2026-11-29, committed `cd81f6e`; 307 unit, 10 suites / 173 checks, VS Code 8, DB 8)
**The learner's Step 3 rules (Option 1):** local-only is the default; Groq only after an explicit per-question opt-in; nothing attached (no files, selections, terminal, screenshots, project data); every privacy and content check runs even after opt-in; code tasks and unknown kinds always stay local; the destination is visible before sending; anything that can't be safely classified fails closed to Ollama; `may-train` stays off.
- [x] `providers/policy.js` (new): data classes (`screen`, `private-code`, `general`), `classifyRequest()` (fails closed), `mayReceive()` (provider privacy classes), and the content checks for a general question: the request shape (exactly Kiritan's rules + one plain-text question, nothing extra), Kiritan's attachment blocks, M0's secret patterns plus **secrets written as plain words**, terminal output and error traces, file paths and links, email addresses, code (two code signals on one line, a line shaped like code, or two lines with a signal), and requests too long to check safely.
- [x] `providers/router.js`: privacy first, then availability (order in its header). `describeDestination()` is the plain sentence the window shows **before** sending.
- [x] Provider privacy classes: Ollama `local`, Groq `no-training` (from its docs; never "local" or "zero retention"), any client that doesn't declare one `unknown` (never used). `config.privacy.mayTrainProviders` (default `false`) for decision 3.
- [x] `core.js`: `ask(question, { general })` (the opt-in travels with that one job), `runGeneralQuestion()` (built by `prompts.generalQuestionMessages`, nothing attached), `previewRoute()` (no AI call), `chooseBrain(kind, messages, { optIn })`.
- [x] **Backstop in `askAI`** (the only door to any AI): right before sending, the exact request is classified again. Anything that isn't a checked general question with the learner's opt-in (or that had a secret hidden from it) is answered locally and recorded as `route.blocked-by-privacy` (`stage: before-sending`). An opted-in question kept local by a content check is recorded with `stage: content-check`. `ai.request` records gained `provider`, `dataClass` and `privacyClass`. Labels only, never content.
- [x] Window: a 🌐 "general question, no code" toggle next to 🎤 (off by default, turns itself off after each question) and a destination line under the ask box, always visible ("💻 Stays on this laptop (Ollama), with your open file." / "☁ Goes to Groq (it doesn't train on your data, but may keep it up to 30 days). Only your question is sent." / "💻 Stays on this laptop (Ollama): your question looks like it contains code."). Before a general question is sent, the line is updated with its exact decision.
- [x] Necessary follow-on changes (Groq is no longer the main brain): Ollama is loaded at start even when Groq is set up; the start-up, mode and "Ollama isn't running" messages and the mode tooltip now say that code stays on this laptop.
- [x] Measured on gemma3:4b (see "Step 3: what I found", item 7)
- [x] Every test whose expectation the policy changed is updated and listed in [m1-baseline.md](m1-baseline.md) ("Step 3: changed checks")

### Step 3: what I found
1. **A secret written as plain words wasn't caught** ("my password is Bear2027z"): M0's patterns need code-like syntax. In the old question path it was hidden only because the same value happened to be in the attached file. The general path attaches nothing, so: the general check now looks for a secret word followed by a value-like word, and on the general path such values become M0 "known secrets" for that one job (placeholders in the request and the logs, using M0's existing `registerKnownSecrets`; `privacy.js` itself is unchanged). **Still true for a NORMAL question (pre-existing, M0):** a password typed as plain words that appears nowhere else in the request reaches the LOCAL model and the daily log as plain text (never Groq). Proposed follow-up, for the learner to decide: apply the same plain-words check to every request.
2. **The test tables found a broken pattern in my own code:** `npm ERR!` was never recognized (a `\b` right after `!` can't match), so that line would have been allowed out. The earlier run stopped at the first wrong row and hid it; both tables now report every wrong row at once.
3. **Two cloud tests became false positives under the new policy:** "Groq's answers are fact-checked too" and "a wrong key switches Groq off" kept passing although Groq was no longer asked. Both now use a general question, and the fact-check test asserts that Groq really answered.
4. **My first code detector would have kept classic beginner questions local** ("what's the difference between == and ===?", "what does {} mean?"), which would have made the feature useless. One code signal is now still a question; two signals on a line, a line shaped like code, or two lines with signals count as code. Questions that must be allowed, and leaks that must be stopped, are both tested.
5. **Terminal checks anchored to the start of a line never fired,** because the question sits inside the template line ("My question (...): PS C:\..."). They're no longer anchored.
6. **The destination line takes space:** the default text first wrapped onto 2 lines and shrank the content area (at 380 px only the top of the diff showed), and at 460 px the card's button row landed exactly on the pinning edge (sub-pixel rounding), which showed the band on an un-pinned card. The default text is now one short line, and the sticky row has 1 px of slack (`bottom: -1px`). Caught by the layout suite and the screenshots.
7. **gemma3:4b measurement:** see [m1-baseline.md](m1-baseline.md), "Step 3: gemma3:4b on Code with me, plans and build steps".

### Step 4: Reliability, plus the learner's decisions A and B and the preview rule ✅ (2026-11-29; after the learner's final checks: 336 unit, see m1-baseline.md)
**The learner's input (2026-11-29):** decision A (keep gemma3:4b as the planner; better prompt, validation and deterministic checks; nothing sent to Groq automatically), decision B (detect secrets written as plain words in EVERY request, local ones too, and redact them before sending, logging and auditing, without weakening existing scanning), and **the preview rule**: the preview and the real send never disagree in a less private direction (💻 shown → stays local even if Groq becomes available; ☁ shown → falling back to Ollama is allowed).
- [x] **G1, the preview rule:** the window sends the destination it showed (`allowCloud`); `main.js` treats a missing value as local; the router keeps a request local (`kept-local-as-shown`) when 💻 was shown. Callers without a preview (tests, the API) keep the old default.
- [x] **G2, decision B:** `privacy.js` finds secrets written as plain words ("my password is …", "api key: …") in the **prose** of every AI request (`protectMessages`) and of everything saved (`scrubText`: logs, activity, teaching.json, errors.log). Prose = outside Kiritan's `<<< >>>` attachments and ``` code blocks; values that are code expressions (`req.headers.authorization`, `process.env.X`, calls) don't count. The commit scanner (`scanSecrets`) and `redactSecrets` are **unchanged**; known formats keep their own labels (the plain-words matches are added last). `policy.js` uses the same detector. The Step 3 job-only workaround for general questions was removed (now covered everywhere).
- [x] **G3, reliability:** `providers/reliability.js` (retries: network, 5xx, and a 429 asking to wait ≤ 5 s; at most 2; full-jitter backoff ≥ the provider's retry-after; never after the first streamed piece, answer or hidden thinking; Stop wins, also during a wait) and `providers/health.js` (switched off on a bad key or HTTP 402; paused on a rate limit up to 24 h; the **circuit breaker** opens on an outage for 60 s, doubling to 10 min, and the next request after the pause is the probe; **proactive limits**: a request Groq already said it would refuse (0 requests left today, too few tokens left this minute) isn't sent; a `HealthMonitor` checks a **free** endpoint only while something is down, 60 s doubling to 10 min). `core.js`: `askCloud` with limits and retries, `cloudFailed` through the health state, HTTP 402 → Groq off for the session, audited `provider.disabled`, announced; start-up failures use the same rules; Ollama health checks when it wasn't running at start; Ollama first-token (240 s) and idle (90 s) timeouts; local counters `retries` and `healthChecks` in `cloud-usage.json` (every attempt counts as a request); monitors stop at shutdown. Settings: `config.reliability`.
- [x] **G4, decision A:** `prompts.planProblems()`: deterministic plan checks shown on the plan card (fewer than 4 or more than 8 steps, PostgreSQL without CREATE TABLE, non-.sql migrations, an API with no endpoints, steps without files, no file tree). The plan prompt was improved by measurement (below), and the plan parser accepts extra words in the "STEPS" header.
- [x] Tests: fake timers and schedulers (nothing really waits), fakes only, the network guard on. Mutation checks: with the "a piece arrived" line removed, the no-retry-after-first-word test fails (3 requests instead of 1); with the plain-words step switched off, the new secrets-flow test fails.

### Step 4: what I found
1. **My first plan-prompt change made plans WORSE:** "STEPS (4 to 8 numbered steps, one per line):" was copied back as "STEPS (4 numbered steps):", which the parser didn't read (0 steps, although the model wrote 4 good ones). The template header is "STEPS:" again, and the parser now accepts extra words before the colon.
2. **gemma3:4b copied "-- no database" 6 times out of 6**, first from the template ("or '-- no database' if none is needed"), then from a rule that only said when to use it. With no such wording anywhere in the prompt: **3 of 3 plans had tables** (see m1-baseline.md).
3. **An M0 label changed during development:** the plain-words matches were first added before M0's patterns, so a Groq key after "my key is" was labeled `prose-secret` instead of `groq-key`. An existing M0 test caught it; the plain-words matches are now added last, so every existing label stays.
4. **My own test mistakes, caught by the tests:** an assertion counted a phrase that appears twice in every fake answer by design (now a unique marker), and a UTF-16 slice cut an emoji in half (now `startsWith`).
5. **Open (not changed):** whether Groq counts `GET /models` against its free daily request limit isn't documented in what I read. Health checks only run while the circuit is open, at most every 60 s, backing off to every 10 min, and each one is counted locally in `cloud-usage.json`.

### Step 4: the learner's final checks (before the commit)
1. **"A passing `/models` check must not permanently reset the backoff while chat keeps failing": it DID, and it's fixed.** The health monitor called `recordSuccess()`, which reset `openCount`, so with a working model list and a broken chat, every cycle started over at 60 s with a 3-attempt request. Now `healthCheckPassed()` may end a circuit pause early only ONCE per failure streak and never resets the backoff; the request after an outage is a **single-attempt probe**; only a working chat answer resets everything; no new health checks are started after an early probe failed. Measured in a test: 60 s → (check) → probe (1 attempt) → 120 s → probe → 240 s; after a working answer, back to 60 s with retries. Against the old `core.js`, the test fails (6 requests instead of 4).
2. **"Redaction must happen before data is persisted": one gap found and fixed.** Every log path already redacted before writing (daily log `scrubText`; activity and events `scrubDeep`; `teaching.json`; the audit log; `errors.log` via `describeCrash`). But Code with me's **undo copy** (`logs/undo/<id>/N.txt`, written by `cowork.writeFiles`) stored the ORIGINAL file as plain text, which in the Move-to-.env flow is the file with the hard-coded key. It's now written through `redactSecrets` (M0's patterns plus the known `.env` values; Undo itself restores from memory, so it still restores the exact file). The secrets-flow test now reads the undo copy and every saved file after Accept: it failed before the fix. (Not persisted by Kiritan: sandbox run folders hold temporary copies of the code being run and are deleted after each run.)
3. **"HTTP 402 disables Groq for the whole session and can't be bypassed": two holes closed.** A health check that was already waiting kept running after a 402 (it couldn't re-enable Groq, since nothing clears `disabledReason`, but it announced "can be reached again"); it's now cancelled. And `askAI` now checks `cloudReady()` right before sending, so a route made earlier, or a forged one, is answered locally. Tested: after a 402, the waiting check is cancelled, a passing check changes nothing, a reset outage state changes nothing, a forged cloud route is answered locally, and no request reaches Groq again. Against the old `core.js`, the test fails.

### Step 5: Local usage per provider ✅ (2026-11-29, committed `41af5f9`; 345 unit, 10 suites / 175 checks, VS Code 8, DB 8)
**The learner's requirements:** local-only storage; no analytics or telemetry; provider requests, tokens where available, retries, fallbacks, errors and estimated usage; measured tokens clearly apart from estimates; never prompts, code, secrets or responses in usage records; no invented token counts; no unrelated UI redesign.
- [x] Reused: the per-day usage idea of `logs/cloud-usage.json` (now one store for every provider), the tokens Groq already reports (`x_groq.usage`) and Ollama already reports (`prompt_eval_count`, `eval_count`), the usage event and `init` payload in `main.js`, and the Today tab's `#cloud-usage` line and its `.pc-load` style.
- [x] `providers/usage.js` (new): per day and provider (31 days kept): requests (every attempt, since a retry uses quota too), retries, fallbacks ("answered on your laptop instead", counted only when the laptop really answered), requests **not sent** because a known limit was reached, health checks, errors by **fixed reason labels**. Tokens in two groups that are never added together: **reported** (the provider's own numbers) and **estimated** (≈ characters ÷ 3.5, only for a count the provider didn't report). `sanitizeStore` writes only that shape: numbers, fixed labels, and a short model name.
- [x] `logs/provider-usage.json` (in the Git-ignored `logs/`): the only usage store. Today's numbers in the old `cloud-usage.json` are carried over once on upgrade day, and the old file is never written again.
- [x] **No invented numbers:** `ai.js` now says whether Ollama REPORTED each count (it leaves the prompt count out for a cached prompt, and the old code turned that into 0); the adapter keeps a count Groq didn't send as `null`. Not reported → estimated, labeled "≈ … estimated (not reported)".
- [x] Recorded in `core.js` where providers are really asked: each Groq attempt, its retries, its reported or estimated tokens and limits, its errors (or "not sent"), each model-list check (start-up and health checks), each local answer with Ollama's reported or estimated tokens, and Ollama errors (`ollama-timeout`, `network`, `other`; Stop isn't an error).
- [x] Today tab: one new line for Ollama (`#local-usage`), same style as the Groq line, which keeps its wording and adds "tokens reported by Groq", "≈ … estimated", retries, errors, "not sent" and why it's off (a bad key, or "it asked for payment; Kiritan never pays").
- [x] Tests: `tests/usage.test.js` (9: the store, sanitizing, no invented numbers, every counter, no text of any kind in the file, the upgrade, the Today summary); `cloud.test.js` and `reliability.test.js` read the new file; the cloud window suite +2 checks for the two lines.

### Step 6: Drills, docs, final baseline ✅ (2026-11-29, not committed; the learner commits and tags `m1`; 353 unit, 10 suites / 175 checks, VS Code 8; numbers in m1-baseline.md)
**The learner's scope:** the full baseline; no key / cloud off; private and unknown kinds never reach the cloud; outages, 402 and rate limits cause no privacy downgrade or paid usage; cancellation, retry limits, circuit breakers and fallback; secret redaction in requests, logs, audit, undo copies, teaching data and errors; usage records without prompts, code, secrets or answers; retention and migration; docs, limitations and setup. Focused tests for each issue, one consolidated baseline, no unrelated features, $0 and fakes only.
- [x] `tests/m1-drills.test.js` (new, 7 drills through `core.js` with the fake Groq, the fake Ollama and the network guard): **2a** no key (the running fake Groq receives no request at all, not even a model list); **2b** a key but `cloud.enabled: false`; **3** with Groq **ready**, 11 kinds of private work (question, review, engineering review, explain, terminal, guided, problem, Look, Code with me, plan, Commit coach) plus an unknown kind with a **forged** cloud route: zero Groq chat requests; **4** outage (1 attempt + 2 retries, then local), Ollama failing mid-session (an error, never Groq), Ollama known down (a clear error), 0 requests left (not sent), HTTP 402 (one request, never retried, zero afterwards); **6+7** a known-format key, a `.env` value in no known format and a password typed as words, through a normal question, a general question, a blocked proposal → Move it to .env → Accept (undo copy), `teaching.json` and `describeCrash`: none of them in any request body or any saved file; the usage file holds no text; **8** retention (only the old daily log goes, audited first; undo, usage and today's log stay; usage keeps 31 days; an old `config.json` gets the privacy and reliability defaults); **nothing up** (below).
- [x] Scope 5 is covered by existing tests (mapped in m1-report.md): 20 in `reliability.test.js`, Stop in `cloud.test.js` and `stop.e2e`, the cloud window suite.
- [x] **Mutation checks, each restored afterwards (the final `git diff` shows only the fixes):** fix 1 reverted → the nothing-up drill fails at start; fix 2 reverted → it fails at the Commit coach; an unknown kind classified `general` → drill 3 fails (`cloud` instead of `local`); plain-words detection off → drill 6 fails ("typed password found in AI requests"); fix 3 reverted → drills 4 and nothing-up fail on the line text.
- [x] Docs: [m1-report.md](m1-report.md) (new), [security.md](security.md) (M1 threat rows, 9 protections, 7 provider limitations), the README (the privacy claims, the Groq section, the 🌐 toggle and the destination line, the Today lines, the provider files, the settings, problems), CLAUDE.md.

### Step 6: what I found
1. **My own M1 proposal claimed something false:** "with Ollama down and no cloud, the deterministic features still work". In fact `start()` threw at the Ollama check when no cloud provider was set up, so file watching, the sandbox self-test and `ready` never happened. **Fix 1 (`core.js`):** a failed Ollama check now always just marks local AI unavailable, says what still works, starts the free Ollama health check, and finishes starting; `askAI` gives a clear "no AI answer right now (your code never goes to the cloud)" error. Regression test: the nothing-up drill.
2. **The Commit coach hid its safety warnings when no AI could answer** (a staged `.env` was only flagged inside a view that was never shown, because the AI call threw first). **Fix 2 (`gitcoach.js`):** the warnings and their fix commands are shown anyway, with "write your own message"; Stop is still a Stop. Regression test: the nothing-up drill (staged `.env`, Ollama down).
3. **Found by looking at the screenshot, after the drills passed:** with nothing up, fix 1's `ready` immediately replaced its own warning with "Ready! Save a file and I'll review it." (a promise nobody could keep), and the line under the ask box still promised "💻 Stays on this laptop (Ollama), with your open file." **Fix 3 (`router.js`, `core.js`, `renderer.js`):** the line says "💻 No AI answer: Ollama isn't running (nothing sent)." whenever the route is local and Ollama is down (nothing overwrites that line; it refreshes when Ollama comes back), and `ready` carries `{ ai: "none" | "general-only" }`, so the status says "Ready, but no AI answers until Ollama runs…". Normal runs show exactly the old texts. Regression tests: a new `router.test.js` test (also checks the text isn't longer than the everyday line, so it doesn't wrap) and the drills. Screenshots at 460 px and 380 px: one line, no page errors. **Not changed (old behavior):** the status bar shows only the latest message, so VOICEVOX's start-up messages replace any earlier status a moment later; that's why the persistent line matters.
4. **The README described the pre-M1 routing as current:** "With [a key], your code and questions go to Groq" and "Groq first, your laptop as backup". Both are false since Step 3 and were privacy claims. Rewritten (and checked against the real texts in the code).
5. **"SQL checks still work without AI" (in this plan's Step 6 list) was overstated:** the SQL checker only runs on Code with me proposals and plans, which need an AI answer first, so with no AI there's nothing to check. The checker itself is proven by the real-PostgreSQL test. Documented in security.md (limitation 5).
6. **Measured for the docs, not changed:** the plain-words detector catches "my password is …", "password: …" and "api key: …", and misses "it's … for the db", "the db uses …" and "use … to log in". The docs now give these measured examples instead of a general claim.
7. **My own test mistakes, caught before they counted:** the first live-comments check used a code snippet that gives no summary (null); a mutation was written as a line comment that turned the rest of the line into a comment (a syntax error is not a red check, so it was redone); a waitFor in my screenshot script had its arguments in the wrong order.

## Open decisions (for the learner, before Step 3)

1. ~~A deliberate path for general questions~~: **decided 2026-11-29: Option 1** (explicit per-question opt-in, built in Step 3). The original options are kept below for the record.
   Without one, decision 1 means Groq is never used.
   - **Option 1 (my recommendation):** an explicit "General question: send **no** code" choice in the ask box. The question goes alone (no file, selection, terminal or editor facts); the content check still keeps it local if it contains code, file paths or secret-like text; the label says it may go to Groq (no training; may be kept up to 30 days). The default stays "about my code" (local), so it's opt-in per question and fails closed.
   - **Option 2:** keep everything local in M1. Groq stays configured but unused.
   - Either way, the content check **cannot recognize confidential prose** (a business idea, a client's name). Only the learner can decide that a question is general.
2. ~~The Accept-button proposal~~: **decided** (Option A, built; see "The Accept-button fix" above). The tests ended up in their own suite (`layout.e2e.mjs`) instead of the code suite, so the fix touches none of the isolation fix's files and can be committed separately.

## $0 check

| Item | Cost |
|---|---|
| Ollama (local models) | free, runs on the laptop |
| Groq free tier (about 1,000 requests/day, 8,000 tokens/minute per model) | free, no card needed |
| New dependencies | none planned (built-in `fetch`) |
| Usage tracking | local JSON, no monitoring service |
| Tests | fakes only; the benchmark is opt-in and sends only its own sample code |
| Health checks | free endpoints (`/models`, `/api/tags`), no chat tokens |
