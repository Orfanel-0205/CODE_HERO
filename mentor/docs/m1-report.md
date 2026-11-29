# M1 report: Providers, Privacy Routing & Reliability

**Status:** complete on 2026-11-29, waiting for the learner's review, commit and `m1` tag. Plan and step-by-step evidence: [m1-plan.md](m1-plan.md). Every number: [m1-baseline.md](m1-baseline.md). What is and isn't protected: [security.md](security.md).

## In one paragraph

Before M1, Groq was Kiritan's main brain: with a key, your code, files and questions went to the cloud first. After M1, **your code, files, diffs, terminal output, VS Code context and screen always stay on your laptop** (Ollama). Groq only gets a general question that you mark 🌐 and that passes the privacy checks, with nothing attached. Anything Kiritan can't classify stays local (fail closed). Failures never make anything less private: an outage, a limit or a payment request only ever moves a question from Groq to your laptop. Kiritan never pays: at most 2 retries, a request Groq said it would refuse is never sent, and HTTP 402 switches Groq off for the session. And when nothing is up at all (no Ollama, no key), Kiritan still starts and says honestly that no AI can answer.

## The learner's decisions, and where they live in code

| Decision | Where | Proven by |
|---|---|---|
| 1. Strict: private data stays on Ollama; Groq only gets general questions with no code | `providers/policy.js` (`classifyRequest`, `mayReceive`, content checks), `providers/router.js`, the backstop in `core.askAI` | `policy.test.js`, `router.test.js`, drill 3 |
| 2. Unknown task kinds = `private-code` | `classifyRequest` (`unknown-kind`) | `policy.test.js`, drill 3 (a forged cloud route) |
| 3. `may-train` off by default, never a fallback | `config.privacy.mayTrainProviders`, `mayReceive` | `policy.test.js`, drill 8 (an old config gets `false`) |
| Option 1: an explicit per-question opt-in | the 🌐 toggle, `mentor.ask(q, { general: true })` | `cloud.test.js`, the cloud window suite |
| A: keep gemma3:4b as planner, better prompt + deterministic checks | `prompts.planProblems()`, the plan prompt | `planner.test.js`, measured in m1-baseline.md |
| B: plain-words secrets in every request and everything saved | `privacy.js` (`locateProse`, `protectMessages`, `scrubText`) | `privacy.test.js`, `secrets-flow.test.js`, drill 6 |
| The preview rule: never less private than what the window showed | `allowCloud`, `kept-local-as-shown` | `reliability.test.js` ("the destination shown before sending is an upper limit") |
| $0 budget | `health.js` (402 → off), `limitProblem`, `reliability.js` (≤ 2 retries) | `reliability.test.js`, drill 4 |
| Deferred: schemas and a visible "Why" per answer | — | — |

## What each step delivered

| Step | Commit | What |
|---|---|---|
| 0 | `d147cab` | The approved plan and the baseline at `m0` |
| Before 1 + Accept-button fix | (in `b168417`) | Window tests get their own window file and web storage; the Accept row stays visible (CSS only) |
| 1 | `b168417` | One generic OpenAI-compatible adapter; Groq as a preset. Bug found by a characterization test: `<think>` tags split across stream pieces leaked |
| 2 | `528f862` | The Ollama adapter, the registry, the router (no routing change yet); the **test network guard** |
| 3 | `cd81f6e` | **The privacy policy switched on**: data classes, the 🌐 opt-in, the content checks, the backstop, the destination line |
| 4 | `7d8c0f9`, `ffa1c13` | Retries, circuit breaker, rate-limit pauses, proactive limits, health checks, the 402 guard; decisions A and B; the preview rule; the learner's 3 final checks (3 bugs fixed) |
| 5 | `41af5f9` | Local usage per provider (`logs/provider-usage.json`), reported vs estimated tokens, the Today lines |
| 6 | not committed | The release drills, 3 fixes, the docs, the final baseline |

## Step 6: the learner's scope, item by item

| # | What was asked | How it was checked | Result |
|---|---|---|---|
| 1 | The complete baseline | `npm test`, the 10 window suites, the real VS Code suite, the real PostgreSQL test | All pass (numbers below) |
| 2 | Works with cloud disabled and no Groq key | Drills 2a, 2b and **nothing up** | ✅ after fixes 1–3 |
| 3 | Private tasks and unknown kinds never reach the cloud | Drill 3: 11 kinds of private work + an unknown kind with a forged cloud route, Groq ready | ✅ 0 Groq chat requests |
| 4 | Outages, 402 and rate limits cause no privacy downgrade or paid usage | Drill 4 | ✅ |
| 5 | Cancellation, retry limits, circuit breakers, Ollama fallback | Existing tests: `reliability.test.js` (20, including "Stop wins", "at most 2 retries", the circuit doubling, the single-attempt probe, 402), `cloud.test.js` (Stop cancels in under a second, no fallback), `stop.e2e` and the cloud window suite | ✅ (no new tests needed) |
| 6 | Secret redaction in requests, logs, audit, undo copies, teaching data and errors | Drill 6+7 (three kinds of secret, every request body, every file under `logs/`, the crash line) | ✅ |
| 7 | Usage records hold no prompts, code, secrets or answers | Drill 6+7 + `usage.test.js` (the allowlist test) | ✅ |
| 8 | Retention and migration | Drill 8 + `usage.test.js` (the one-time `cloud-usage.json` upgrade) | ✅ |
| 9 | Docs, limitations, setup | README, security.md, this report, m1-plan.md, CLAUDE.md | ✅ 1 privacy claim corrected |

## Issues found in Step 6

| # | Issue | Fix | Regression test |
|---|---|---|---|
| 1 | With Ollama down and no key, `start()` threw: no file watching, no sandbox self-test, no `ready`. My own M1 proposal had claimed the opposite | `core.js`: Ollama down only marks local AI unavailable; start finishes; the free health check watches for Ollama; `askAI` explains why there's no answer | Nothing-up drill (fails with the fix reverted) |
| 2 | The Commit coach hid its safety warnings (a staged `.env`) when the AI call failed | `gitcoach.js`: warnings and fix commands are shown without AI | Nothing-up drill (fails with the fix reverted) |
| 3 | Found in the screenshot after the drills passed: the window said "Ready! Save a file and I'll review it." and the destination line promised an answer, with no AI available | `router.js`, `core.js`, `renderer.js`: "💻 No AI answer: Ollama isn't running (nothing sent)." and an honest ready status | New `router.test.js` test + drills 4 and nothing-up (fail with the fix reverted); screenshots at 460 and 380 px |
| 4 | The README still said "your code and questions go to Groq" and "Groq first" | README rewritten against the real texts in the code | — (docs) |
| 5 | "SQL checks still work without AI" was overstated: they only run on AI proposals and plans | Documented (security.md, limitation 5) | — (docs) |

## Final baseline (on the final code)

See [m1-baseline.md](m1-baseline.md), "Step 6", for the per-suite numbers.

## Known limitations (short list; the full list is in security.md)

- "No training" and "may keep up to 30 days" are **Groq's** promises; Kiritan can't check them.
- The content checks **can't recognize confidential ideas** (a business plan, a client's name). Only mark 🌐 for questions you'd post in public.
- The plain-words secret detector misses unusual phrasings (measured: "it's … for the db"). Never type secrets into questions.
- A 402 switch-off lasts for the session; a restart tries Groq once more.
- Whether Groq counts the `/models` health check against the free limit isn't documented.
- Undo copies (`logs/undo/`) are redacted but never pruned.
- The status bar shows only the latest message, so VOICEVOX's start-up messages replace earlier ones; the destination line and the Today tab keep the AI state visible.

## $0 check

No paid API, hosting, subscription or card. No new dependencies in M1 (built-in `fetch`). Usage is counted in a local JSON file, never sent anywhere. Health checks use free endpoints. Every automated test uses fakes, and the network guard fails any test that connects outside the laptop.

## QA lessons from M1 (for the portfolio)

- **False positives in tests:** the bridge test passed on its own timeout; two cloud tests kept passing after Groq stopped being asked. Fixed with positive controls and checking that the thing really happened.
- **Mutation testing:** every fix was reverted once to prove its test fails without it.
- **Characterization tests** before moving code found the split-`<think>` leak in Step 1.
- **Telemetry integrity:** "not reported" is not 0. Kiritan never invents a measured number.
- **Look at the real screen:** fix 3 was invisible to every automated check and obvious in one screenshot.
