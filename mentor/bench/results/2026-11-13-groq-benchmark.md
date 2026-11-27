# Kiritan model benchmark: Groq (free plan) vs. the laptop model, 2026-11-13

Power: plugged in. 13 real Kiritan tasks (reviews, teaching, honesty traps, full A–F reviews), **3 runs per Groq model**.
Every check is plain code. Honesty is counted on the raw answers, before the fact-checker.
Raw log: `2026-11-13-groq-run.log`. The run was cut off during gemma3:4b's first run (the window closed), so only
10 of its tasks are here. Its full 3-run scores are in the Phase 1 report.

| Model | Checks passed (all runs) | Per run | Invented errors | False "fixed" | Avg time per task |
|---|---|---|---|---|---|
| **groq: openai/gpt-oss-120b** | **154/162 = 95.1%** | 50 · 52 · 52 of 54 | **0** | 1 | 4.6 s |
| groq: openai/gpt-oss-20b | 156/162 = 96.3% | 52 · 52 · 52 of 54 | 1 | 0 | 4.4 s |
| groq: qwen/qwen3.8-27b | 152/162 = 93.8% | 50 · 49 · 53 of 54 | 3 | 0 | 12.9 s |
| gemma3:4b (laptop, 10 tasks only) | 32/37 = 86.5% | | 0 | 0 | 3.8 s |

Real free-plan limits (from Groq's headers): **1,000 requests/day and 8,000 tokens/minute** per model.

## Decision: keep `openai/gpt-oss-120b`

- 120b and 20b are tied on these review/teaching tasks (one check apart, within run-to-run noise).
- 120b made **no invented errors**. Its one false "fixed" claim was removed by the fact-checker, which is what the guards are for.
- "Code with me" and project planning are about **writing** whole files, which the benchmark doesn't measure yet. There, the
  bigger model's extra capacity matters most, and both models have the same limits, so the bigger one costs nothing extra.
- qwen3.8-27b: slower (12.9 s per task) and 3 invented errors. Not chosen.
- Every model made at least one false claim again, so `guards.js` stays exactly as strict as it is.

Next benchmark to add: code-writing tasks (proposal → tests pass), so the next choice is based on what Code with me really does.
